import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { estimateContextTokens, streamEventSchema, type StreamEvent } from '@ai-chat/shared';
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
import { pngDataUrl } from '../testing/images';
import { contentChunk, imageResponse, sseResponse, usageChunk } from '../testing/openrouter';
import { fakeClassifier } from '../testing/safety';
import { testImageStore } from '../testing/storage';

/**
 * Depois da falha da imagem (#152, ajuste da Ateliê): "Responder em texto" e
 * "Tentar de novo" reaproveitam a descrição já gravada (`retryOf`), sem
 * duplicá-la no histórico. A tentativa toma a mensagem na mesma transação
 * que grava a resposta: duplo clique ou corrida grava uma vez só.
 */
const db = testDb();
const store = testImageStore();
const NOW = new Date('2026-12-22T15:00:00Z');
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);
const PROMPT = 'Um gato laranja tomando sol na janela';
const IMAGE_COST_USD = 0.0013;

interface Wire {
  messages?: { role: string; content: unknown }[];
}

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function spendable(wallet: { franchiseMicropoints: number; topupMicropoints: number }): number {
  return wallet.franchiseMicropoints + wallet.topupMicropoints;
}

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

/** OpenRouter simulada: a imagem falha nas chamadas de número `failOn` (1, 2…). */
function fakeOpenRouter(failOn: readonly number[] = [1]) {
  const calls: { url: string; body: Wire }[] = [];
  let imageCalls = 0;
  const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
    const body = JSON.parse(init?.body as string) as Wire;
    calls.push({ url: url as string, body });
    if ((url as string).endsWith('/images')) {
      imageCalls += 1;
      if (failOn.includes(imageCalls)) return Promise.resolve(new Response('{}', { status: 500 }));
      return Promise.resolve(imageResponse({ bytes: fakePng(), costUsd: IMAGE_COST_USD }));
    }
    return Promise.resolve(
      sseResponse([contentChunk('Resposta.'), ...usageChunk((POLICY_TOKENS + 150) / 1e9)]),
    );
  });
  return { fetch, calls };
}

async function setup() {
  const textModelId = await seedChat(db, {
    plan: PLAN,
    model: testModel({ inputModalities: ['text', 'image'] }),
  });
  await db.doc('plans/plus').set({ ...PLAN, models: { gpt: textModelId } });
  const imageModelId = await seedImageModel(db);
  const user = await chatUser(db, 'plus');
  await creditTopUp(db, {
    uid: user.uid,
    eventId: `evt-${randomUUID()}`,
    micropoints: 50_000_000,
  });
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { ...user, imageModelId, textModelId, conversationId: conversation.id };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function app(ctx: Ctx, openRouter = fakeOpenRouter()) {
  return {
    target: chatApp(db, {
      fetch: openRouter.fetch,
      safetyFetch: fakeClassifier(Array<'allow'>(20).fill('allow')).fetch,
      now: () => NOW,
      imageModelId: ctx.imageModelId,
      imageStore: store,
    }),
    openRouter,
  };
}

type Target = Parameters<typeof request>[0];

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

function replyText(target: Target, ctx: Ctx, retryOf: string, content = PROMPT) {
  return post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
    requestId: randomUUID(),
    modelId: ctx.textModelId,
    content,
    retryOf,
  });
}

async function messagesOf(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc): Record<string, unknown> => ({ id: doc.id, ...doc.data() }));
}

async function walletAfterAllowance(target: Target, ctx: Ctx) {
  await request(target)
    .get('/catalog')
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA);
  return readWallet(db, ctx.uid);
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

describe('nova tentativa depois da falha da imagem (#152)', () => {
  it('a falha deixa a descrição gravada marcada para nova tentativa', async () => {
    const ctx = await setup();
    const { target } = app(ctx);

    const userMessageId = await failedImage(target, ctx);

    const messages = await messagesOf(ctx.conversationId);
    expect(messages.map((m) => [m['role'], m['status']])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ]);
    const conversation = await db.doc(`conversations/${ctx.conversationId}`).get();
    expect(conversation.get('failedImageMessageId')).toBe(userMessageId);
  });

  it('"Responder em texto" reaproveita a descrição: sem nova mensagem do usuário nem prompt repetido', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const userMessageId = await failedImage(target, ctx);

    const response = await replyText(target, ctx, userMessageId);

    expect(response.status).toBe(200);
    const start = parseEvents(response.text)[0];
    expect(start).toMatchObject({ type: 'start', userMessageId });
    const messages = await messagesOf(ctx.conversationId);
    expect(messages.map((m) => [m['role'], m['position']])).toEqual([
      ['user', 0],
      ['assistant', 1],
      ['assistant', 2],
    ]);
    const conversation = await db.doc(`conversations/${ctx.conversationId}`).get();
    expect(conversation.get('failedImageMessageId')).toBeUndefined();
    const sent = openRouter.calls.find((c) => c.url.endsWith('/chat/completions'))?.body.messages;
    expect(sent?.filter((m) => m.content === PROMPT)).toHaveLength(1);
    expect(sent?.at(-1)).toEqual({ role: 'user', content: PROMPT });
    expect((await db.doc(`conversations/${ctx.conversationId}`).get()).get('messageCount')).toBe(3);
  });

  it('"Tentar de novo" gera pela mesma descrição, com reserva e acerto, sem duplicá-la', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const userMessageId = await failedImage(target, ctx);
    const before = await walletAfterAllowance(target, ctx);

    const response = await generate(target, ctx, { retryOf: userMessageId });

    expect(response.status, response.text).toBe(200);
    expect(parseEvents(response.text).at(-1)).toMatchObject({ type: 'done' });
    const messages = await messagesOf(ctx.conversationId);
    expect(messages.filter((m) => m['role'] === 'user')).toHaveLength(1);
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', status: 'complete', position: 2 });
    expect(spendable(await readWallet(db, ctx.uid))).toBe(spendable(before) - 1_300_000);
  });

  it('a nova tentativa que falha de novo pode ser tentada outra vez', async () => {
    const ctx = await setup();
    const { target } = app(ctx, fakeOpenRouter([1, 2]));
    const userMessageId = await failedImage(target, ctx);

    const again = await generate(target, ctx, { retryOf: userMessageId });
    expect(parseEvents(again.text).at(-1)).toMatchObject({ type: 'error' });
    const third = await generate(target, ctx, { retryOf: userMessageId });
    expect(third.status, third.text).toBe(200);

    expect(parseEvents(third.text).at(-1)).toMatchObject({ type: 'done' });
    expect((await messagesOf(ctx.conversationId)).filter((m) => m['role'] === 'user')).toHaveLength(
      1,
    );
  });

  it('repetir a tentativa já feita: 409 sem chamar a OpenRouter nem reservar', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const userMessageId = await failedImage(target, ctx);
    await replyText(target, ctx, userMessageId);
    openRouter.fetch.mockClear();

    for (const response of [
      await replyText(target, ctx, userMessageId),
      await generate(target, ctx, { retryOf: userMessageId }),
    ]) {
      expect(response.status).toBe(409);
      expect((response.body as { code?: string }).code).toBe('MESSAGE_NOT_RETRYABLE');
    }
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('duplo clique (duas tentativas ao mesmo tempo): grava uma resposta só e cobra uma vez', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const userMessageId = await failedImage(target, ctx);
    const before = await walletAfterAllowance(target, ctx);

    const responses = await Promise.all([
      generate(target, ctx, { retryOf: userMessageId }),
      generate(target, ctx, { retryOf: userMessageId }),
    ]);

    expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
    const messages = await messagesOf(ctx.conversationId);
    expect(messages.map((m) => m['role'])).toEqual(['user', 'assistant', 'assistant']);
    const after = await readWallet(db, ctx.uid);
    expect(spendable(after)).toBe(spendable(before) - 1_300_000);
    expect(after.heldMicropoints).toBe(0);
    // A disputa pela carteira no emulador faz a transação perdedora repetir.
  }, 15_000);

  it('não vale para mensagem respondida, com outra mensagem depois ou com texto diferente', async () => {
    const ctx = await setup();
    const { target } = app(ctx, fakeOpenRouter([2]));
    const ok = await generate(target, ctx);
    const start = parseEvents(ok.text)[0];
    if (start?.type !== 'start') throw new Error('sem start');

    expect((await replyText(target, ctx, start.userMessageId)).status).toBe(409);

    const failed = await failedImage(target, ctx);
    expect((await replyText(target, ctx, failed, 'outra coisa')).status).toBe(400);
    await post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
      requestId: randomUUID(),
      modelId: ctx.textModelId,
      content: 'Outra pergunta',
    });
    expect((await replyText(target, ctx, failed)).status).toBe(409);
  });
});

describe('contrato da escolha e da nova tentativa (#152)', () => {
  it('recusa intentId com retryOf e qualquer um deles com images: 400 sem chamar a OpenRouter', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const image = { dataUrl: pngDataUrl(), width: 1, height: 1 };

    const responses = [
      await generate(target, ctx, { intentId: 'i1', retryOf: 'm1' }),
      await post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
        requestId: randomUUID(),
        modelId: ctx.textModelId,
        content: PROMPT,
        intentId: 'i1',
        retryOf: 'm1',
      }),
      await post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
        requestId: randomUUID(),
        modelId: ctx.textModelId,
        content: PROMPT,
        intentId: 'i1',
        images: [image],
      }),
    ];

    expect(responses.map((r) => r.status)).toEqual([400, 400, 400]);
    expect(responses.map((r) => (r.body as { code?: string }).code)).toEqual([
      'INVALID_REQUEST',
      'INVALID_REQUEST',
      'INVALID_REQUEST',
    ]);
    expect(openRouter.fetch).not.toHaveBeenCalled();
  });
});
