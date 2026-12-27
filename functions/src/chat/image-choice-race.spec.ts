import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import request from 'supertest';
import {
  estimateContextTokens,
  streamEventSchema,
  type PlanId,
  type StreamEvent,
} from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
import { GENERATOR_POLICY } from '../safety/policy';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  seedImageModel,
  TEST_PLAN,
  testModel,
} from '../testing/chat';
import { testDb } from '../testing/firestore';
import { fakePng } from '../testing/generated-images';
import { contentChunk, imageResponse, sseResponse, usageChunk } from '../testing/openrouter';
import { fakeClassifier } from '../testing/safety';
import { clearSpend, spendOf } from '../testing/spend';
import { testImageStore } from '../testing/storage';
import { idempotentId } from './conversations';
import { claimImageRequest } from './image-requests';

/**
 * Corridas na escolha do cartão e na nova tentativa (#152, revisão do Prumo):
 * a perdedora sai na transação que toma a escolha, antes de abrir qualquer
 * chamada paga na OpenRouter, e com o erro certo. A falha da imagem só deixa
 * a descrição à espera quando ela ainda é a última pergunta da conversa.
 */
const db = testDb();
const store = testImageStore();
/** Dia só deste arquivo: o contador global de gasto é um só no emulador. */
const NOW = new Date('2027-01-14T15:00:00Z');
const DAY = '2027-01-14';
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);
/** "servidor" marca o gatilho (#57): o texto também passa pelo classificador. */
const PROMPT = 'uma foto do servidor na praia';
const IMAGE_COST_USD = 0.0013;
/** Custo do texto respondido, em nano-USD (o `usageChunk` recebe USD). */
const TEXT_COST_NANO_USD = POLICY_TOKENS + 150;

beforeEach(async () => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  await clearSpend(db, DAY);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

interface FakeOptions {
  /** Chamadas de imagem (1, 2…) que falham. */
  failImageOn?: readonly number[];
  /** Segura a chamada de imagem até o teste soltar. */
  imageGate?: Promise<void>;
}

/** OpenRouter simulada: texto em `/chat/completions`, imagem em `/images`. */
function fakeOpenRouter({ failImageOn = [], imageGate }: FakeOptions = {}) {
  let imageCalls = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
    if ((url as string).endsWith('/images')) {
      imageCalls += 1;
      const call = imageCalls;
      if (imageGate) await imageGate;
      if (failImageOn.includes(call)) return new Response('{}', { status: 500 });
      return imageResponse({ bytes: fakePng(), costUsd: IMAGE_COST_USD });
    }
    return sseResponse([contentChunk('Resposta.'), ...usageChunk(TEXT_COST_NANO_USD / 1e9)]);
  });
  const calls = (path: string) =>
    fetch.mock.calls.filter(([url]) => (url as string).endsWith(path)).length;
  return { fetch, calls };
}

async function setup(planId: PlanId = 'plus', { topUp = 50_000_000 } = {}) {
  const textModelId = await seedChat(db, {
    plan: PLAN,
    model: testModel({ inputModalities: ['text', 'image'] }),
  });
  await db.doc('plans/plus').set({ ...PLAN, models: { gpt: textModelId } });
  const imageModelId = await seedImageModel(db);
  const user = await chatUser(db, planId);
  if (topUp > 0) {
    await creditTopUp(db, { uid: user.uid, eventId: `evt-${randomUUID()}`, micropoints: topUp });
  }
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { ...user, imageModelId, textModelId, conversationId: conversation.id };
}

type Ctx = Awaited<ReturnType<typeof setup>>;
type Target = Parameters<typeof request>[0];

function app(
  ctx: Ctx,
  openRouter = fakeOpenRouter(),
  { now = () => NOW }: { now?: () => Date } = {},
) {
  const classifier = fakeClassifier(Array<'allow'>(20).fill('allow'));
  let pending: (() => Promise<void>) | null = null;
  let classified = 0;
  const safetyFetch: typeof globalThis.fetch = async (...args) => {
    classified += 1;
    const run = pending;
    pending = null;
    await run?.();
    return classifier.fetch(...args);
  };
  return {
    target: chatApp(db, {
      fetch: openRouter.fetch,
      safetyFetch,
      now,
      imageModelId: ctx.imageModelId,
      imageStore: store,
    }),
    openRouter,
    /**
     * Na próxima classificação, que vem depois das conferências antecipadas e
     * antes da reserva, roda `step`: a outra aba da corrida chega ali.
     */
    meanwhile: (step: () => Promise<void>) => {
      pending = step;
    },
    classified: () => classified,
  };
}

function post(target: Target, ctx: Ctx, path: string, body: object) {
  return request(target)
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send(body);
}

function generate(target: Target, ctx: Ctx, extra: object = {}) {
  return post(target, ctx, `/conversations/${ctx.conversationId}/images`, {
    requestId: randomUUID(),
    prompt: PROMPT,
    ...extra,
  });
}

function sendText(target: Target, ctx: Ctx, extra: object = {}, content = PROMPT) {
  return post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
    requestId: randomUUID(),
    modelId: ctx.textModelId,
    content,
    ...extra,
  });
}

/**
 * Franquia e revisão da conta no primeiro catálogo: fora da corrida, senão a
 * disputa dessas transações atrasa um dos pedidos e desfaz a corrida.
 */
async function warmUp(target: Target, ctx: Ctx) {
  await request(target)
    .get('/catalog')
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA);
}

async function createIntent(target: Target, ctx: Ctx): Promise<string> {
  await warmUp(target, ctx);
  const response = await post(target, ctx, `/conversations/${ctx.conversationId}/image-intents`, {
    requestId: randomUUID(),
    prompt: PROMPT,
  });
  expect(response.status).toBe(201);
  return (response.body as { intentId: string }).intentId;
}

/** Gera uma imagem que falha e devolve o id da descrição gravada. */
async function failedImage(target: Target, ctx: Ctx): Promise<string> {
  const response = await generate(target, ctx);
  const events = parseEvents(response.text);
  expect(events.at(-1)).toMatchObject({ type: 'error' });
  const start = events[0];
  if (start?.type !== 'start') throw new Error('sem start');
  return start.userMessageId;
}

async function messagesOf(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc): Record<string, unknown> => ({ id: doc.id, ...doc.data() }));
}

async function conversationOf(conversationId: string) {
  return (await db.doc(`conversations/${conversationId}`).get()).data() ?? {};
}

function codeOf(response: request.Response): unknown {
  return (response.body as { code?: string }).code;
}

/** Grava `count` imagens grátis já entregues hoje (São Paulo). */
async function seedUsedFree(uid: string, count: number) {
  const expiresAt = Timestamp.fromMillis(NOW.getTime() + 60_000);
  const holds = Object.fromEntries(
    Array.from({ length: count }, () => [
      randomUUID(),
      { status: 'used', expiresAt, planId: 'free' },
    ]),
  );
  await db.doc(`imageQuotas/${uid}`).set({ day: DAY, holds });
}

/** A outra escolha do cartão foi gravada (a vencedora da corrida). */
async function chosenElsewhere(ctx: Ctx, intentId: string, choice: 'image' | 'text') {
  const conversation = db.doc(`conversations/${ctx.conversationId}`);
  await db.runTransaction((tx) => {
    tx.update(conversation, { pendingIntentId: FieldValue.delete() });
    tx.update(conversation.collection('messages').doc(intentId), { intent: choice });
    return Promise.resolve();
  });
}

describe('corrida pela mesma escolha: a perdedora não abre chamada paga (#152)', () => {
  it('"Responder em texto" duas vezes no mesmo cartão: a perdedora não chama a OpenRouter', async () => {
    const ctx = await setup();
    const { target, openRouter, meanwhile, classified } = app(ctx);
    const intentId = await createIntent(target, ctx);
    meanwhile(() => chosenElsewhere(ctx, intentId, 'text'));

    const response = await sendText(target, ctx, { intentId });

    expect(classified()).toBeGreaterThan(0);
    expect(response.status).toBe(409);
    expect(codeOf(response)).toBe('IMAGE_INTENT_NOT_PENDING');
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('"Responder em texto" contra "Gerar imagem" no mesmo cartão: nenhuma perdedora chama a OpenRouter', async () => {
    const ctx = await setup();
    const { target, openRouter, meanwhile } = app(ctx);
    const first = await createIntent(target, ctx);
    meanwhile(() => chosenElsewhere(ctx, first, 'image'));
    const text = await sendText(target, ctx, { intentId: first });
    const second = await createIntent(target, ctx);
    meanwhile(() => chosenElsewhere(ctx, second, 'text'));
    const image = await generate(target, ctx, { intentId: second });

    expect([text.status, image.status]).toEqual([409, 409]);
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('"Responder em texto" duas vezes na mesma falha: a perdedora não chama a OpenRouter', async () => {
    const ctx = await setup();
    const { target, openRouter, meanwhile, classified } = app(
      ctx,
      fakeOpenRouter({ failImageOn: [1] }),
    );
    const retryOf = await failedImage(target, ctx);
    openRouter.fetch.mockClear();
    const before = classified();
    // A vencedora já tomou a descrição: o ponteiro saiu da conversa.
    meanwhile(() =>
      db
        .doc(`conversations/${ctx.conversationId}`)
        .update({ failedImageMessageId: FieldValue.delete() })
        .then(() => undefined),
    );

    const response = await sendText(target, ctx, { retryOf });

    expect(classified()).toBeGreaterThan(before);
    expect(response.status).toBe(409);
    expect(codeOf(response)).toBe('MESSAGE_NOT_RETRYABLE');
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('erro depois do stream aberto: cancela a chamada e o pior caso fica no gasto do dia', async () => {
    const ctx = await setup();
    const { target, openRouter, meanwhile } = app(ctx);
    const idempotencyKey = randomUUID();
    await warmUp(target, ctx);
    // A mesma mensagem (#123) gravada por outro envio depois da conferência antecipada.
    meanwhile(() =>
      db
        .doc(
          `conversations/${ctx.conversationId}/messages/${idempotentId(ctx.uid, idempotencyKey)}`,
        )
        .set({ role: 'user', content: 'Oi, servidor', position: 0 })
        .then(() => undefined),
    );

    const response = await sendText(target, ctx, { idempotencyKey }, 'Oi, servidor');

    expect(response.status).toBe(409);
    expect(openRouter.fetch).toHaveBeenCalledTimes(1);
    expect(openRouter.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    // A OpenRouter pode ter começado a cobrar: o pior caso vai ao gasto do dia (#132).
    expect(await spendOf(db, DAY)).toBeGreaterThan(0);
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });
});

describe('corrida no Free pela última grátis do dia (#152)', () => {
  it('a perdedora recebe 409 IMAGE_INTENT_NOT_PENDING, sem reservar saldo', async () => {
    const ctx = await setup('free', { topUp: 0 });
    await seedUsedFree(ctx.uid, 4);
    const { target, openRouter, meanwhile } = app(ctx);
    const intentId = await createIntent(target, ctx);
    // A vencedora gerou pelo mesmo cartão e tomou a última grátis.
    meanwhile(async () => {
      await chosenElsewhere(ctx, intentId, 'image');
      await seedUsedFree(ctx.uid, 5);
    });

    const response = await generate(target, ctx, { intentId });

    expect(response.status).toBe(409);
    expect(codeOf(response)).toBe('IMAGE_INTENT_NOT_PENDING');
    expect(openRouter.fetch).not.toHaveBeenCalled();
    const reservations = await db.collection('reservations').where('uid', '==', ctx.uid).get();
    expect(reservations.empty).toBe(true);
  });
});

describe('na transação, a escolha vale antes da grátis do dia (#152)', () => {
  it('cartão já escolhido e grátis esgotada: IMAGE_INTENT_NOT_PENDING, não DailyFreeTaken', async () => {
    const ctx = await setup('free', { topUp: 0 });
    const { target } = app(ctx);
    const intentId = await createIntent(target, ctx);
    await chosenElsewhere(ctx, intentId, 'image');
    await seedUsedFree(ctx.uid, 5);

    const claim = claimImageRequest(db, {
      uid: ctx.uid,
      conversationId: ctx.conversationId,
      requestId: randomUUID(),
      prompt: PROMPT,
      modelId: ctx.imageModelId,
      planId: 'free',
      dailyFree: true,
      intentId,
      now: NOW,
    });

    await expect(claim).rejects.toMatchObject({ code: 'IMAGE_INTENT_NOT_PENDING' });
  });
});

describe('a falha só deixa a descrição à espera quando ela é a última pergunta (#152)', () => {
  it('imagem lenta (U1) e outra mensagem respondida (U2) antes da falha: sem nova tentativa', async () => {
    const ctx = await setup();
    let release!: () => void;
    const imageGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { target } = app(ctx, fakeOpenRouter({ failImageOn: [1], imageGate }));

    const slow = generate(target, ctx).then((response) => response);
    await vi.waitFor(async () => {
      expect(await messagesOf(ctx.conversationId)).toHaveLength(1);
    });
    const second = await sendText(target, ctx, {}, 'Outra pergunta');
    expect(parseEvents(second.text).at(-1)).toMatchObject({ type: 'done' });
    release();
    const first = await slow;

    expect(parseEvents(first.text).at(-1)).toMatchObject({ type: 'error' });
    expect(await conversationOf(ctx.conversationId)).not.toHaveProperty('failedImageMessageId');
  });

  it('cancelada antes do start: a descrição não fica à espera de nova tentativa', async () => {
    const ctx = await setup();
    const controller = new AbortController();
    let armed = false;
    // A próxima leitura do relógio depois do classificador é a da reserva: o
    // cliente sai ali, depois das checagens e antes do `start`.
    const now = () => {
      if (armed) {
        armed = false;
        controller.abort();
      }
      return NOW;
    };
    const { target, openRouter, meanwhile } = app(ctx, fakeOpenRouter(), { now });
    meanwhile(() => {
      armed = true;
      return Promise.resolve();
    });
    const server = (target as { listen: (port: number) => import('node:http').Server }).listen(0);
    const { port } = server.address() as { port: number };
    try {
      await fetch(`http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/images`, {
        method: 'POST',
        headers: {
          Authorization: ctx.auth,
          'User-Agent': BROWSER_UA,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requestId: randomUUID(), prompt: PROMPT }),
        signal: controller.signal,
      }).catch(() => undefined);

      await vi.waitFor(async () => {
        const messages = await messagesOf(ctx.conversationId);
        expect(messages.map((m) => [m['role'], m['status']])).toEqual([
          ['user', 'complete'],
          ['assistant', 'error'],
        ]);
      });
      await vi.waitFor(async () => {
        expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
      });
      expect(openRouter.calls('/images')).toBe(0);
      expect(await conversationOf(ctx.conversationId)).not.toHaveProperty('failedImageMessageId');
    } finally {
      server.close();
    }
  });
});
