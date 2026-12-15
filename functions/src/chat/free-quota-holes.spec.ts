import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { readWallet } from '../billing/credits';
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

// Leitura de plans/free controlada pelo teste; o resto do catálogo é o real.
const freePlanRead = vi.hoisted(() => ({ reject: false }));
vi.mock('../catalog/catalog', async (importOriginal) => {
  const original = await importOriginal<typeof import('../catalog/catalog')>();
  return {
    ...original,
    readPlan: vi.fn((...args: Parameters<typeof original.readPlan>) =>
      freePlanRead.reject && args[1] === 'free'
        ? Promise.reject(new Error('firestore indisponível'))
        : original.readPlan(...args),
    ),
  };
});

const db = testDb();
const DAY_1 = new Date('2026-12-03T18:00:00Z');
const DAY_2 = new Date('2026-12-04T18:00:00Z');

/** Assinante Plus com um modelo próprio; o Free tem outro (#92). */
async function plusSubscriberWithZeroBalance(plusAllowanceNanoUsd = 0) {
  const freeModelId = await seedChat(db);
  const plusModelId = `model-${randomUUID()}`;
  await db.doc(`models/${plusModelId}`).set(testModel({ tier: 'standard', name: 'Modelo Plus' }));
  await db.doc('plans/plus').set({
    ...TEST_PLAN,
    allowanceNanoUsd: plusAllowanceNanoUsd,
    models: { gpt: plusModelId },
  });
  const user = await chatUser(db, 'plus');
  return { ...user, plusModelId, freeModelId };
}

function send(auth: string, modelId: string, now: Date, fetch: typeof globalThis.fetch) {
  return request(chatApp(db, { fetch, now: () => now }))
    .post('/messages')
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), modelId, content: 'Olá' });
}

afterEach(() => {
  freePlanRead.reject = false;
});

function reply() {
  return vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));
}

describe('a cota do Free nunca paga modelo de fora do Free', () => {
  it('cota de ontem sobrando, sem saldo pago: modelo do plano hoje dá 403 sem chamar a OpenRouter (#92)', async () => {
    const ctx = await plusSubscriberWithZeroBalance();
    // Ontem a cota foi concedida e quase toda sobrou.
    expect((await send(ctx.auth, ctx.freeModelId, DAY_1, reply())).status).toBe(200);
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await send(ctx.auth, ctx.plusModelId, DAY_2, fetch);

    expect(response.status).toBe(403);
    expect((response.body as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  describe('cota ativa e plans/free sem como validar: 503 sem reservar', () => {
    async function withActiveQuota() {
      const ctx = await plusSubscriberWithZeroBalance();
      expect((await send(ctx.auth, ctx.freeModelId, DAY_1, reply())).status).toBe(200);
      return ctx;
    }

    async function expectRefused(ctx: { uid: string; auth: string; plusModelId: string }) {
      const fetch = vi.fn<typeof globalThis.fetch>();
      const response = await send(ctx.auth, ctx.plusModelId, DAY_1, fetch);
      expect(response.status).toBe(503);
      // 5xx leva a mensagem genérica em pt-BR, sem detalhe interno.
      expect(response.body).toEqual({
        code: 'PLAN_UNAVAILABLE',
        message: 'Serviço temporariamente indisponível. Tente novamente.',
      });
      expect(fetch).not.toHaveBeenCalled();
      expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    }

    it('plans/free ausente', async () => {
      const ctx = await withActiveQuota();
      await db.doc('plans/free').delete();
      await expectRefused(ctx);
    });

    it('plans/free inválido', async () => {
      const ctx = await withActiveQuota();
      await db.doc('plans/free').set({ models: {} });
      await expectRefused(ctx);
    });

    it('leitura de plans/free rejeitada', async () => {
      const ctx = await withActiveQuota();
      freePlanRead.reject = true;
      await expectRefused(ctx);
    });
  });

  describe('saldo pago que cobre a mensagem não depende de plans/free', () => {
    const breakFreePlan = {
      ausente: () => db.doc('plans/free').delete(),
      inválido: () => db.doc('plans/free').set({ models: {} }),
      'com leitura rejeitada': () => {
        freePlanRead.reject = true;
        return Promise.resolve();
      },
    };

    for (const [label, breakIt] of Object.entries(breakFreePlan)) {
      it(`plans/free ${label}: assinante com saldo pago envia normalmente`, async () => {
        const ctx = await plusSubscriberWithZeroBalance(50_000_000);
        await breakIt();
        const fetch = vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));

        const response = await send(ctx.auth, ctx.plusModelId, DAY_1, fetch);

        expect(response.status).toBe(200);
        expect(fetch).toHaveBeenCalledTimes(1);
        const wallet = await readWallet(db, ctx.uid);
        expect(wallet.franchiseMicropoints).toBe(50_000_000 - 150);
        expect(wallet.freeQuotaMicropoints).toBeUndefined();
      });
    }

    it('plans/free ilegível e modelo do Free sem saldo pago: 403 sem reservar nem chamar a OpenRouter (#92)', async () => {
      const ctx = await plusSubscriberWithZeroBalance();
      freePlanRead.reject = true;
      const fetch = vi.fn<typeof globalThis.fetch>();

      const response = await send(ctx.auth, ctx.freeModelId, DAY_1, fetch);

      // Sem como confirmar a cota, valem só os modelos do plano.
      expect(response.status).toBe(403);
      expect((response.body as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
      expect(fetch).not.toHaveBeenCalled();
      expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    });
  });
});
