import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { catalogResponseSchema, streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  TEST_PLAN,
  testModel,
  userCostUsd,
} from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';

const db = testDb();
// 15h em São Paulo, 3 de dezembro.
const NOW = new Date('2026-12-03T18:00:00Z');
const DAY = '2026-12-03';
// Fator 1000 (seedChat): a cota do Free de teste (1.000.000 nUSD) vale 1 ponto.
const QUOTA = 1_000_000;

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

const BRANDS = ['claude', 'gpt', 'gemini'] as const;

/** Um modelo de teste por marca, com o prefixo no id. */
async function brandModels(prefix: string): Promise<Record<(typeof BRANDS)[number], string>> {
  const ids = Object.fromEntries(
    BRANDS.map((brand) => [brand, `${prefix}-${brand}-${randomUUID()}`]),
  );
  for (const id of Object.values(ids)) await db.doc(`models/${id}`).set(testModel());
  return ids as Record<(typeof BRANDS)[number], string>;
}

/**
 * Assinante com três modelos no plano e três no Free, sem nenhum em comum
 * (#92). `allowanceNanoUsd: 0` deixa o saldo do plano zerado.
 */
async function subscriber(planId: 'plus' | 'pro', allowanceNanoUsd: number) {
  await seedChat(db);
  const free = await brandModels('free');
  const own = await brandModels(planId);
  await db.doc('plans/free').set({ ...TEST_PLAN, models: free });
  await db.doc(`plans/${planId}`).set({ ...TEST_PLAN, allowanceNanoUsd, models: own });
  const user = await chatUser(db, planId);
  return { ...user, free, own, freeModelId: free.gpt, planModelId: own.gpt };
}

function plusSubscriber(allowanceNanoUsd: number) {
  return subscriber('plus', allowanceNanoUsd);
}

function send(auth: string, modelId: string, fetch: typeof globalThis.fetch = vi.fn(), now = NOW) {
  return request(chatApp(db, { fetch, now: () => now }))
    .post('/messages')
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), modelId, content: 'Olá' });
}

async function catalog(auth: string, now = NOW) {
  const response = await request(chatApp(db, { now: () => now }))
    .get('/catalog')
    .set('Authorization', auth);
  expect(response.status).toBe(200);
  return catalogResponseSchema.parse(response.body);
}

function reply() {
  return vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));
}

describe('cota diária do Free para o assinante que zerou (bloco 2, #92)', () => {
  it.each(['plus', 'pro'] as const)(
    '%s zerado: o catálogo traz as três marcas com os modelos do Free',
    async (planId) => {
      const ctx = await subscriber(planId, 0);

      const result = await catalog(ctx.auth);

      expect(result.planId).toBe(planId);
      expect(result.freeQuotaOnly).toBe(true);
      expect(result.models.map((m) => [m.brand, m.id])).toEqual([
        ['claude', ctx.free.claude],
        ['gpt', ctx.free.gpt],
        ['gemini', ctx.free.gemini],
      ]);
    },
  );

  it.each(['plus', 'pro'] as const)(
    '%s zerado envia com modelo do Free, pagando com a cota do dia',
    async (planId) => {
      const ctx = await subscriber(planId, 0);
      const fetch = reply();

      const response = await send(ctx.auth, ctx.freeModelId, fetch);

      expect(response.status).toBe(200);
      expect(parseEvents(response.text).at(-1)).toEqual({ type: 'done', emptyResponse: false });
      const quota = await db.doc(`users/${ctx.uid}/ledger/allowance-free-${DAY}_allowance`).get();
      expect(quota.data()).toMatchObject({ source: 'free_quota', freeQuotaMicropoints: QUOTA });
      expect(await readWallet(db, ctx.uid)).toEqual({
        franchiseMicropoints: 0,
        topupMicropoints: 0,
        heldMicropoints: 0,
        freeQuotaMicropoints: QUOTA - 150,
        freeQuotaPeriodId: DAY,
      });
    },
  );

  it.each(['plus', 'pro'] as const)(
    '%s zerado com modelo do próprio plano: 403 MODEL_NOT_IN_PLAN sem reservar nem chamar a OpenRouter',
    async (planId) => {
      const ctx = await subscriber(planId, 0);
      const fetch = vi.fn<typeof globalThis.fetch>();

      const response = await send(ctx.auth, ctx.planModelId, fetch);

      expect(response.status).toBe(403);
      expect((response.body as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
      expect(fetch).not.toHaveBeenCalled();
      expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    },
  );

  it('com saldo do plano: catálogo do plano e modelo do Free recusado com 403', async () => {
    const ctx = await plusSubscriber(50_000_000);

    const result = await catalog(ctx.auth);
    const response = await send(ctx.auth, ctx.freeModelId);

    expect(result.freeQuotaOnly).toBe(false);
    expect(result.models.map((m) => m.id)).toEqual([ctx.own.claude, ctx.own.gpt, ctx.own.gemini]);
    expect(response.status).toBe(403);
    expect((response.body as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
  });

  it('não concede a cota a quem ainda tem saldo do plano', async () => {
    const ctx = await plusSubscriber(50_000_000);

    const response = await send(ctx.auth, ctx.planModelId, reply());

    expect(response.status).toBe(200);
    const quota = await db.doc(`users/${ctx.uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
    expect((await readWallet(db, ctx.uid)).freeQuotaPeriodId).toBeUndefined();
  });

  it('volta aos modelos do plano com o crédito da franquia do mês seguinte', async () => {
    const ctx = await plusSubscriber(0);
    expect((await catalog(ctx.auth)).freeQuotaOnly).toBe(true);
    await db.doc('plans/plus').update({ allowanceNanoUsd: 50_000_000 });
    const nextMonth = new Date('2027-01-04T18:00:00Z');

    const result = await catalog(ctx.auth, nextMonth);
    const response = await send(ctx.auth, ctx.planModelId, reply(), nextMonth);

    expect(result.freeQuotaOnly).toBe(false);
    expect(result.models.map((m) => m.id)).toEqual([ctx.own.claude, ctx.own.gpt, ctx.own.gemini]);
    expect(response.status).toBe(200);
  });

  it('volta aos modelos do plano depois de uma recarga, que paga o envio', async () => {
    const ctx = await plusSubscriber(0);
    expect((await send(ctx.auth, ctx.freeModelId, reply())).status).toBe(200);
    await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: 10_000 });

    const result = await catalog(ctx.auth);
    const freeResponse = await send(ctx.auth, ctx.freeModelId);
    const planResponse = await send(ctx.auth, ctx.planModelId, reply());

    expect(result.freeQuotaOnly).toBe(false);
    expect(result.models.map((m) => m.id)).toEqual([ctx.own.claude, ctx.own.gpt, ctx.own.gemini]);
    expect(freeResponse.status).toBe(403);
    expect(planResponse.status).toBe(200);
    const wallet = await readWallet(db, ctx.uid);
    // A recarga paga o plano; a sobra da cota do Free não é tocada.
    expect(wallet.topupMicropoints).toBe(10_000 - 150);
    expect(wallet.freeQuotaMicropoints).toBe(QUOTA - 150);
  });

  it('Free não recebe cota extra: segue só com a própria franquia', async () => {
    const modelId = await seedChat(db, { plan: { ...TEST_PLAN, allowanceNanoUsd: 0 } });
    const { uid, auth } = await chatUser(db);

    const response = await send(auth, modelId);

    expect(response.status).toBe(402);
    const quota = await db.doc(`users/${uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
    expect((await catalog(auth)).freeQuotaOnly).toBe(false);
  });
});
