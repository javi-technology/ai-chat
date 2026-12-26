import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { estimateContextTokens, streamEventSchema, type Brand } from '@ai-chat/shared';
import { readWallet } from '../billing/credits';
import { GENERATOR_POLICY } from '../safety/policy';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';

/** Modelo reserva no envio (#131): `models` da OpenRouter, reserva, ledger e aviso. */
const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);
/** "Olá" no preço do `testModel` (1 e 2 nUSD por token), com o `max_tokens` do plano. */
const INPUT_TOKENS = estimateContextTokens(['Olá']);
const WORST_CASE = INPUT_TOKENS + 2 * TEST_PLAN.maxTokens;

/** Modelo de teste com o preço do `testModel` vezes `factor`. */
function model(name: string, factor = 1, overrides: Record<string, unknown> = {}) {
  return testModel({
    openrouterId: `vendor/${name}`,
    promptNanoUsdPerMTokens: 1_000_000 * factor,
    completionNanoUsdPerMTokens: 2_000_000 * factor,
    ...overrides,
  });
}

/** Usuário do Free com um modelo por marca; devolve os ids por marca. */
async function setup(models: Partial<Record<Brand, object>>, plan: Record<string, unknown> = {}) {
  await seedChat(db);
  const ids: Partial<Record<Brand, string>> = {};
  for (const [brand, data] of Object.entries(models)) {
    const id = `model-${randomUUID()}`;
    await db.doc(`models/${id}`).set(data);
    ids[brand as Brand] = id;
  }
  await db.doc('plans/free').set({ ...TEST_PLAN, ...plan, models: ids });
  return { ...(await chatUser(db)), ids };
}

async function send(
  ctx: { uid: string; auth: string; ids: Partial<Record<Brand, string>> },
  brand: Brand,
  respond: () => Response,
  extra: object = {},
) {
  const requestId = randomUUID();
  const bodies: Record<string, unknown>[] = [];
  const held: number[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
    held.push((await readWallet(db, ctx.uid)).heldMicropoints);
    return respond();
  });
  const response = await request(chatApp(db, { fetch, now: () => NOW }))
    .post('/messages')
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, modelId: ctx.ids[brand], content: 'Olá', ...extra });
  const events = response.text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
  const start = events.find((event) => event.type === 'start');
  const reply = start
    ? (
        await db
          .doc(`conversations/${start.conversationId}/messages/${start.assistantMessageId}`)
          .get()
      ).data()
    : undefined;
  return { response, requestId, bodies, held, events, reply };
}

function answer(servedModel: string, costNanoUsd: number) {
  return () =>
    sseResponse([
      contentChunk('Oi', 'gen-1', servedModel),
      ...usageChunk(costNanoUsd / 1e9, { id: 'gen-1', model: servedModel }),
    ]);
}

async function usageOf(uid: string, requestId: string) {
  return (await db.doc(`users/${uid}/ledger/${requestId}_usage`).get()).data();
}

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('envio com modelos reserva (#131)', () => {
  it('manda até duas alternativas em models, com ZDR, e reserva pelo mais caro', async () => {
    const ctx = await setup({
      gpt: model('gpt'),
      claude: model('claude', 3),
      gemini: model('gemini', 2),
    });

    const { bodies, held } = await send(ctx, 'gpt', answer('vendor/gpt', POLICY_TOKENS + 50));

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      model: 'vendor/gpt',
      models: ['vendor/gemini', 'vendor/claude'],
      provider: { zdr: true, data_collection: 'deny' },
    });
    expect(held).toEqual([3 * WORST_CASE]);
  });

  it('outro modelo respondeu: ledger com o modelo e o custo dele, e aviso gravado e no done', async () => {
    const ctx = await setup({ gpt: model('gpt'), claude: model('claude', 3) });
    // A política (absorvida, #57) também é contada no preço de quem respondeu.
    const { requestId, events, reply } = await send(
      ctx,
      'gpt',
      answer('vendor/claude-20261007', 3 * POLICY_TOKENS + 90),
    );

    expect(await usageOf(ctx.uid, requestId)).toMatchObject({
      model: 'vendor/claude-20261007',
      costNanoUsd: 3 * POLICY_TOKENS + 90,
      amountMicropoints: -90,
    });
    expect(await readWallet(db, ctx.uid)).toMatchObject({
      franchiseMicropoints: 1_000_000 - 90,
      heldMicropoints: 0,
    });
    const fallback = { requested: 'gpt', served: 'claude' };
    expect(events.at(-1)).toEqual({ type: 'done', emptyResponse: false, fallback });
    expect(reply).toMatchObject({
      content: 'Oi',
      modelId: ctx.ids.gpt,
      servedModel: 'vendor/claude-20261007',
      fallback,
    });
    expect(logger.info).toHaveBeenCalledWith('openrouter.fallback_used', {
      requestId,
      model: 'vendor/gpt',
      servedModel: 'vendor/claude',
    });
  });

  it('o modelo pedido respondeu, mesmo com a data da versão: sem aviso', async () => {
    const ctx = await setup({ gpt: model('gpt'), claude: model('claude') });

    const { events, reply } = await send(ctx, 'gpt', answer('vendor/gpt-2025-04-14', 100));

    expect(events.at(-1)).toEqual({ type: 'done', emptyResponse: false });
    expect(reply).not.toHaveProperty('fallback');
    expect(logger.info).not.toHaveBeenCalledWith('openrouter.fallback_used', expect.anything());
  });

  it('modelo servido fora da lista: não afirma a troca, mas registra para a equipe', async () => {
    const ctx = await setup({ gpt: model('gpt'), claude: model('claude') });

    const { requestId, events, reply } = await send(ctx, 'gpt', answer('vendor/outro', 100));

    expect(events.at(-1)).toEqual({ type: 'done', emptyResponse: false });
    expect(reply).not.toHaveProperty('fallback');
    expect(logger.warn).toHaveBeenCalledWith('openrouter.served_model_unrecognized', {
      requestId,
      model: 'vendor/gpt',
      servedModel: 'vendor/outro',
    });
  });

  it('sem alternativa: o corpo vai sem models', async () => {
    const ctx = await setup({
      gpt: model('gpt'),
      claude: model('claude', 1, { tier: 'standard' }),
    });

    const { bodies, held } = await send(ctx, 'gpt', answer('vendor/gpt', 100));

    expect(bodies[0]).not.toHaveProperty('models');
    expect(held).toEqual([WORST_CASE]);
  });

  it('modelo oculto não entra na lista', async () => {
    const ctx = await setup({ gpt: model('gpt'), claude: model('claude', 1, { hidden: true }) });

    const { bodies } = await send(ctx, 'gpt', answer('vendor/gpt', 100));

    expect(bodies[0]).not.toHaveProperty('models');
  });

  it('alternativa sem contexto para a política e a mensagem fica de fora', async () => {
    const needed = INPUT_TOKENS + POLICY_TOKENS;
    const ctx = await setup({
      gpt: model('gpt'),
      claude: model('claude', 1, { contextTokens: needed - 1 }),
      gemini: model('gemini', 1, { contextTokens: needed }),
    });

    const { bodies } = await send(ctx, 'gpt', answer('vendor/gpt', 100));

    expect(bodies[0]).toMatchObject({ models: ['vendor/gemini'] });
  });

  it('com imagem, só alternativa com visão', async () => {
    const vision = { inputModalities: ['text', 'image'] };
    const ctx = await setup(
      { gpt: model('gpt', 1, vision), claude: model('claude'), gemini: model('gemini', 1, vision) },
      { contextTokens: 10_000 },
    );
    const dataUrl = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a00', 'hex').toString('base64')}`;

    const { bodies } = await send(ctx, 'gpt', answer('vendor/gpt', 100), {
      images: [{ dataUrl, width: 10, height: 10 }],
    });

    expect(bodies[0]).toMatchObject({ models: ['vendor/gemini'] });
  });

  it('alternativa que não cabe no saldo sai da lista, em vez de causar 402', async () => {
    const ctx = await setup(
      { gpt: model('gpt'), claude: model('claude', 3), gemini: model('gemini', 2) },
      { allowanceNanoUsd: 2 * WORST_CASE },
    );

    const { response, bodies, held } = await send(ctx, 'gpt', answer('vendor/gpt', 100));

    expect(response.status).toBe(200);
    expect(bodies[0]).toMatchObject({ models: ['vendor/gemini'] });
    expect(held).toEqual([2 * WORST_CASE]);
  });

  it('todas falhando: 503, reserva liberada, sem conversa nem consumo', async () => {
    const ctx = await setup({ gpt: model('gpt'), claude: model('claude') });

    const { response, requestId, bodies } = await send(
      ctx,
      'gpt',
      () => new Response('{"error":{"code":503,"message":"x"}}', { status: 503 }),
    );

    expect(bodies).toHaveLength(1);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(await readWallet(db, ctx.uid)).toMatchObject({
      franchiseMicropoints: 1_000_000,
      heldMicropoints: 0,
    });
    expect(await usageOf(ctx.uid, requestId)).toBeUndefined();
    const conversations = await db.collection('conversations').where('uid', '==', ctx.uid).get();
    expect(conversations.empty).toBe(true);
  });

  it('402 em voo: SERVICE_BUSY, log próprio, sem alarme de saldo, e reserva liberada', async () => {
    const ctx = await setup({ gpt: model('gpt') });

    const { response, requestId } = await send(
      ctx,
      'gpt',
      () =>
        new Response(
          JSON.stringify({
            error: { code: 402, metadata: { limit_source: 'openrouter_in_flight_budget' } },
          }),
          { status: 402 },
        ),
    );

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'SERVICE_BUSY' });
    expect(logger.warn).toHaveBeenCalledWith('openrouter.in_flight_budget', {
      requestId,
      status: 402,
    });
    expect(logger.error).not.toHaveBeenCalledWith('openrouter.out_of_credits');
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });
});
