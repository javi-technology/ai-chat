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
import { pngDataUrl, testImage } from '../testing/images';
import { contentChunk, imageResponse, sseResponse, usageChunk } from '../testing/openrouter';
import { fakeClassifier } from '../testing/safety';
import { testImageStore } from '../testing/storage';
import { appendUserMessage } from './conversations';

/**
 * Cartão de desambiguação (#152): o prompt ambíguo vira um cartão na conversa,
 * gravado no servidor, que vale entre dispositivos. A escolha segue o fluxo de
 * imagem (#126) ou de texto e marca o cartão na mesma transação que grava a
 * mensagem; outra mensagem o descarta. A OpenRouter e o classificador são
 * simulados.
 */
const db = testDb();
const store = testImageStore();
const NOW = new Date('2026-12-21T15:00:00Z');
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);
const PROMPT = 'uma foto de um pôr do sol na praia';
/** Custo real da imagem: US$ 0,0013 = 1,3 M de micropontos no fator 1000. */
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

/** Saldo que a pessoa pode gastar: franquia e recarga. */
function spendable(wallet: { franchiseMicropoints: number; topupMicropoints: number }): number {
  return wallet.franchiseMicropoints + wallet.topupMicropoints;
}

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

function bodyOf(response: request.Response): Record<string, unknown> {
  return response.body as Record<string, unknown>;
}

/** OpenRouter simulada: texto em `/chat/completions`, imagem em `/images`. */
function fakeOpenRouter() {
  const calls: { url: string; body: Wire }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
    const body = JSON.parse(init?.body as string) as Wire;
    calls.push({ url: url as string, body });
    if ((url as string).endsWith('/images')) {
      return Promise.resolve(imageResponse({ bytes: fakePng(), costUsd: IMAGE_COST_USD }));
    }
    return Promise.resolve(
      sseResponse([contentChunk('Resposta.'), ...usageChunk((POLICY_TOKENS + 150) / 1e9)]),
    );
  });
  return { fetch, calls };
}

async function setup(model: object = testModel({ inputModalities: ['text', 'image'] })) {
  const textModelId = await seedChat(db, { plan: PLAN, model });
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
  const classifier = fakeClassifier(['allow']);
  return {
    target: chatApp(db, {
      fetch: openRouter.fetch,
      safetyFetch: classifier.fetch,
      now: () => NOW,
      imageModelId: ctx.imageModelId,
      imageStore: store,
    }),
    openRouter,
  };
}

function post(target: Parameters<typeof request>[0], ctx: Ctx, path: string, body: object) {
  return request(target)
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send(body);
}

function createIntent(
  target: Parameters<typeof request>[0],
  ctx: Ctx,
  {
    conversationId = ctx.conversationId,
    prompt = PROMPT,
    requestId = randomUUID(),
    images,
  }: {
    conversationId?: string | null;
    prompt?: string;
    requestId?: string;
    images?: unknown[];
  } = {},
) {
  const path =
    conversationId === null ? '/image-intents' : `/conversations/${conversationId}/image-intents`;
  return post(target, ctx, path, { requestId, prompt, ...(images ? { images } : {}) });
}

function chooseImage(
  target: Parameters<typeof request>[0],
  ctx: Ctx,
  intentId: string,
  prompt = PROMPT,
) {
  return post(target, ctx, `/conversations/${ctx.conversationId}/images`, {
    requestId: randomUUID(),
    prompt,
    intentId,
  });
}

function chooseText(
  target: Parameters<typeof request>[0],
  ctx: Ctx,
  intentId: string,
  content = PROMPT,
) {
  return post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
    requestId: randomUUID(),
    modelId: ctx.textModelId,
    content,
    intentId,
  });
}

function sendText(target: Parameters<typeof request>[0], ctx: Ctx, content: string) {
  return post(target, ctx, `/conversations/${ctx.conversationId}/messages`, {
    requestId: randomUUID(),
    modelId: ctx.textModelId,
    content,
  });
}

async function messagesOf(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc): Record<string, unknown> => ({ id: doc.id, ...doc.data() }));
}

async function intentOf(conversationId: string, intentId: string) {
  return (await db.doc(`conversations/${conversationId}/messages/${intentId}`).get()).data();
}

async function conversationOf(conversationId: string) {
  return (await db.doc(`conversations/${conversationId}`).get()).data();
}

async function reservationsOf(uid: string) {
  return (await db.collection('reservations').where('uid', '==', uid).get()).docs.map((doc) =>
    doc.data(),
  );
}

/** Carteira depois da franquia do mês, que entra no primeiro catálogo ou envio. */
async function walletAfterAllowance(target: Parameters<typeof request>[0], ctx: Ctx) {
  await request(target)
    .get('/catalog')
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA);
  return readWallet(db, ctx.uid);
}

async function created(target: Parameters<typeof request>[0], ctx: Ctx, images?: unknown[]) {
  const response = await createIntent(target, ctx, images ? { images } : {});
  expect(response.status).toBe(201);
  return bodyOf(response) as { conversationId: string; intentId: string };
}

describe('POST /conversations/:id/image-intents (#152)', () => {
  it('grava o cartão pendente na conversa sem reservar, cobrar nem chamar a OpenRouter', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const before = await walletAfterAllowance(target, ctx);

    const { conversationId, intentId } = await created(target, ctx);

    expect(conversationId).toBe(ctx.conversationId);
    expect(await intentOf(conversationId, intentId)).toMatchObject({
      role: 'user',
      kind: 'image_intent',
      content: PROMPT,
      intent: 'pending',
      position: 0,
    });
    expect(await conversationOf(conversationId)).toMatchObject({
      pendingIntentId: intentId,
      messageCount: 1,
    });
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect(await reservationsOf(ctx.uid)).toEqual([]);
    expect(await readWallet(db, ctx.uid)).toEqual(before);
  });

  it('no chat novo, a conversa nasce com o cartão e o título do prompt', async () => {
    const ctx = await setup();
    const { target } = app(ctx);

    const response = await createIntent(target, ctx, { conversationId: null });

    expect(response.status).toBe(201);
    const { conversationId, intentId } = bodyOf(response) as {
      conversationId: string;
      intentId: string;
    };
    expect(await conversationOf(conversationId)).toMatchObject({
      uid: ctx.uid,
      title: PROMPT,
      pendingIntentId: intentId,
    });
  });

  it('o mesmo requestId devolve o mesmo cartão, sem gravar outro', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const requestId = randomUUID();

    const first = await createIntent(target, ctx, { requestId });
    const second = await createIntent(target, ctx, { requestId });

    expect(second.status).toBe(201);
    expect(bodyOf(second)).toEqual(bodyOf(first));
    expect(await messagesOf(ctx.conversationId)).toHaveLength(1);
  });

  it('guarda a referência da imagem anexada (#83) para o caminho do texto', async () => {
    const ctx = await setup();
    const { target } = app(ctx);

    const { intentId } = await created(target, ctx, [testImage(pngDataUrl())]);

    const card = await intentOf(ctx.conversationId, intentId);
    const attachments = card?.['attachments'] as { id: string }[];
    expect(attachments).toHaveLength(1);
    const stored = await db
      .doc(`conversations/${ctx.conversationId}/attachments/${attachments[0]?.id ?? ''}`)
      .get();
    expect(stored.get('messageId')).toBe(intentId);
  });

  it('um cartão novo descarta o pendente anterior', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const first = await created(target, ctx);

    const second = await created(target, ctx);

    expect(await intentOf(ctx.conversationId, first.intentId)).toMatchObject({
      intent: 'dismissed',
    });
    expect(await conversationOf(ctx.conversationId)).toMatchObject({
      pendingIntentId: second.intentId,
    });
  });

  it('recusa conversa de outra pessoa e prompt vazio ou longo demais', async () => {
    const ctx = await setup();
    const other = await setup();
    const { target } = app(ctx);

    expect((await createIntent(target, ctx, { conversationId: other.conversationId })).status).toBe(
      404,
    );
    expect((await createIntent(target, ctx, { prompt: '   ' })).status).toBe(400);
    expect((await createIntent(target, ctx, { prompt: 'a'.repeat(4001) })).status).toBe(400);
  });
});

describe('escolha no cartão (#152)', () => {
  it('"Gerar imagem" segue a geração (#126): reserva, acerta só na entrega e fecha o cartão', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const { intentId } = await created(target, ctx);
    const before = await walletAfterAllowance(target, ctx);

    const response = await chooseImage(target, ctx, intentId);

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1)).toMatchObject({ type: 'done' });
    expect(openRouter.calls.map((call) => call.url.split('/').at(-1))).toEqual(['images']);
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'image' });
    const conversation = await conversationOf(ctx.conversationId);
    expect(conversation?.['pendingIntentId']).toBeUndefined();
    const messages = await messagesOf(ctx.conversationId);
    expect(messages.map((m) => [m['kind'] ?? m['role'], m['position']])).toEqual([
      ['image_intent', 0],
      ['user', 1],
      ['assistant', 2],
    ]);
    // Acertado pelo custo real: 1,3 M de micropontos saem do saldo, só na entrega.
    expect(spendable(await readWallet(db, ctx.uid))).toBe(spendable(before) - 1_300_000);
    expect(await reservationsOf(ctx.uid)).toEqual([expect.objectContaining({ status: 'settled' })]);
  });

  it('"Gerar imagem" que falha não cobra nada e o cartão fica escolhido', async () => {
    const ctx = await setup();
    const failing = {
      calls: [],
      fetch: vi.fn<typeof globalThis.fetch>(() =>
        Promise.resolve(new Response('{}', { status: 500 })),
      ),
    };
    const { target } = app(ctx, failing);
    const { intentId } = await created(target, ctx);
    const before = await walletAfterAllowance(target, ctx);

    const response = await chooseImage(target, ctx, intentId);

    expect(parseEvents(response.text).at(-1)).toMatchObject({ type: 'error' });
    expect(spendable(await readWallet(db, ctx.uid))).toBe(spendable(before));
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'image' });
  });

  it('"Responder em texto" envia o prompt com a imagem guardada no cartão', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const image = testImage(pngDataUrl());
    const { dataUrl } = image;
    const { intentId } = await created(target, ctx, [image]);

    const response = await chooseText(target, ctx, intentId);

    expect(response.status).toBe(200);
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'text' });
    const last = openRouter.calls[0]?.body.messages?.at(-1);
    expect(last?.content).toEqual([
      { type: 'text', text: PROMPT },
      { type: 'image_url', image_url: { url: dataUrl } },
    ]);
    // O cartão não entra no contexto: só a mensagem nova, com a imagem.
    expect(openRouter.calls[0]?.body.messages?.filter((m) => m.role === 'user')).toHaveLength(1);
    const user = (await messagesOf(ctx.conversationId)).find(
      (m) => m['role'] === 'user' && m['kind'] === undefined,
    );
    expect(user?.['attachments']).toHaveLength(1);
  });

  it('"Responder em texto" com a imagem e modelo sem visão: 422, cartão segue pendente', async () => {
    const ctx = await setup(testModel());
    const { target, openRouter } = app(ctx);
    const { intentId } = await created(target, ctx, [testImage(pngDataUrl())]);

    const response = await chooseText(target, ctx, intentId);

    expect(response.status).toBe(422);
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'pending' });
  });

  it('outra mensagem enviada descarta o cartão e ele não entra no contexto', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const { intentId } = await created(target, ctx);

    const response = await sendText(target, ctx, 'Na verdade, me conte uma piada');

    expect(response.status).toBe(200);
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'dismissed' });
    expect((await conversationOf(ctx.conversationId))?.['pendingIntentId']).toBeUndefined();
    const sent = openRouter.calls[0]?.body.messages ?? [];
    expect(sent.some((m) => m.content === PROMPT)).toBe(false);
  });

  it('escolher de novo um cartão já escolhido: 409 sem reservar nem chamar a OpenRouter', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx);
    const { intentId } = await created(target, ctx);
    await chooseText(target, ctx, intentId);
    openRouter.fetch.mockClear();

    const image = await chooseImage(target, ctx, intentId);
    const text = await chooseText(target, ctx, intentId);

    for (const response of [image, text]) {
      expect(response.status).toBe(409);
      expect(bodyOf(response)['code']).toBe('IMAGE_INTENT_NOT_PENDING');
    }
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect(await reservationsOf(ctx.uid)).toHaveLength(1);
  });

  it('cartão descartado também recusa a escolha (outro dispositivo)', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const { intentId } = await created(target, ctx);
    await sendText(target, ctx, 'Outra pergunta');

    const response = await chooseImage(target, ctx, intentId);

    expect(response.status).toBe(409);
    expect(bodyOf(response)['code']).toBe('IMAGE_INTENT_NOT_PENDING');
  });

  it('duas escolhas ao mesmo tempo: só uma vale, e a outra não deixa cobrança', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const { intentId } = await created(target, ctx);
    const before = await walletAfterAllowance(target, ctx);

    const responses = await Promise.all([
      chooseImage(target, ctx, intentId),
      chooseImage(target, ctx, intentId),
    ]);

    // A outra perde na transação da mensagem (409) ou na disputa pela carteira.
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'image' });
    expect((await messagesOf(ctx.conversationId)).filter((m) => m['role'] === 'user')).toHaveLength(
      2,
    );
    const after = await readWallet(db, ctx.uid);
    expect(spendable(after)).toBe(spendable(before) - 1_300_000);
    expect(after.heldMicropoints).toBe(0);
  });

  it('no Free, "Gerar imagem" usa a grátis do dia, sem tirar do saldo', async () => {
    const ctx = await setup();
    await db.doc(`users/${ctx.uid}`).set({ planId: 'free' });
    const { target } = app(ctx);
    const { intentId } = await created(target, ctx);
    const before = await walletAfterAllowance(target, ctx);

    const response = await chooseImage(target, ctx, intentId);

    const done = parseEvents(response.text).at(-1);
    expect(done).toMatchObject({ type: 'done', image: { dailyFree: true } });
    expect(spendable(await readWallet(db, ctx.uid))).toBe(spendable(before));
    expect(await reservationsOf(ctx.uid)).toEqual([]);
    expect(await intentOf(ctx.conversationId, intentId)).toMatchObject({ intent: 'image' });
  });

  it('na transação, duas escolhas concorrentes do mesmo cartão gravam uma vez só', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const { intentId } = await created(target, ctx);
    const choose = (choice: 'image' | 'text') =>
      appendUserMessage(
        db,
        ctx.uid,
        ctx.conversationId,
        {
          content: PROMPT,
          requestId: randomUUID(),
          modelId: ctx.textModelId,
          intent: { id: intentId, choice },
        },
        NOW,
      );

    const results = await Promise.allSettled([choose('image'), choose('text')]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.reason).toMatchObject({ code: 'IMAGE_INTENT_NOT_PENDING' });
  });

  it('prompt diferente do cartão é recusado', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const { intentId } = await created(target, ctx);

    expect((await chooseImage(target, ctx, intentId, 'outra coisa')).status).toBe(400);
    expect((await chooseText(target, ctx, intentId, 'outra coisa')).status).toBe(400);
  });

  it('cartão de outra conversa não vale', async () => {
    const ctx = await setup();
    const { target } = app(ctx);
    const { intentId } = await created(target, ctx);
    const other = db.collection('conversations').doc();
    await other.set({ uid: ctx.uid, title: 'Outra', messageCount: 0 });

    const response = await post(target, ctx, `/conversations/${other.id}/images`, {
      requestId: randomUUID(),
      prompt: PROMPT,
      intentId,
    });

    expect(response.status).toBe(409);
  });
});
