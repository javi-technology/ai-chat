import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { catalogResponseSchema } from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
import { writeWallet } from '../billing/wallet';
import { readPlan } from '../catalog/catalog';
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
import { resolveActiveModels } from './active-models';

/**
 * Combinação da #91 (pacotes acumulativos, FIFO e teto 2×) com a #92 (modelos
 * por marca) e a #102 (cota do Free só para quem não cobre nenhuma mensagem acessível).
 * Fator 1000 (`seedChat`): 1 nUSD = 1 microponto. Modelo de teste: 1 nUSD por
 * token de entrada e 2 por token de saída.
 */
const db = testDb();
const DEC = new Date('2026-12-05T15:00:00Z');
const JAN = new Date('2027-01-05T15:00:00Z');
const JAN_10 = new Date('2027-01-10T15:00:00Z');
const BRANDS = ['claude', 'gpt', 'gemini'] as const;

async function brandModels(prefix: string) {
  const ids = Object.fromEntries(
    BRANDS.map((brand) => [brand, `${prefix}-${brand}-${randomUUID()}`]),
  );
  for (const id of Object.values(ids)) await db.doc(`models/${id}`).set(testModel());
  return ids as Record<(typeof BRANDS)[number], string>;
}

/**
 * Free com `max_tokens` 100 (menor mensagem: 5 + 100 × 2 = 205 µpts) e
 * franquia diária `freeAllowance`; Pro com `max_tokens` 1.000 (menor
 * mensagem: 5 + 1.000 × 2 = 2.005 µpts), franquia mensal `proAllowance` e o
 * acúmulo da #91 (3 meses, teto 2×) do `PLAN_DEFINITIONS`.
 */
async function proSubscriber({
  proAllowance,
  freeAllowance = 1_000_000,
}: {
  proAllowance: number;
  freeAllowance?: number;
}) {
  await seedChat(db);
  const free = await brandModels('free');
  const pro = await brandModels('pro');
  await db
    .doc('plans/free')
    .set({ ...TEST_PLAN, maxTokens: 100, allowanceNanoUsd: freeAllowance, models: free });
  // Plus sem modelo visível: só os do Pro e do Free contam aqui (#102).
  await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: 'plus-ausente' } });
  await db.doc('plans/pro').set({
    ...TEST_PLAN,
    maxTokens: 1000,
    contextTokens: 64_000,
    allowanceNanoUsd: proAllowance,
    models: pro,
  });
  const user = await chatUser(db, 'pro');
  return { ...user, free, pro };
}

async function catalog(auth: string, now: Date) {
  const response = await request(chatApp(db, { now: () => now }))
    .get('/catalog')
    .set('Authorization', auth);
  expect(response.status).toBe(200);
  return catalogResponseSchema.parse(response.body);
}

/** Envio cobrado em `charged` micropontos do usuário. */
function send(auth: string, modelId: string, now: Date, charged: number) {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(charged))]));
  return request(chatApp(db, { fetch, now: () => now }))
    .post('/messages')
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), modelId, content: 'Olá' });
}

/** Saldo por pacote (id → micropontos) e recarga, para conferir a ordem de consumo. */
async function balances(uid: string) {
  const wallet = await readWallet(db, uid);
  return {
    lots: Object.fromEntries((wallet.franchiseLots ?? []).map((lot) => [lot.id, lot.micropoints])),
    topup: wallet.topupMicropoints,
    freeQuota: wallet.freeQuotaMicropoints,
  };
}

describe('pacotes acumulativos (#91) e conjunto de modelos ativo (#92)', () => {
  it('Pro com pacotes acumulados abaixo do pior caso mínimo do plano entra no conjunto do Free', async () => {
    const ctx = await proSubscriber({ proAllowance: 1000 });
    await catalog(ctx.auth, DEC);

    // Dezembro e janeiro acumulados: 2.000 µpts, no teto de 2× e abaixo de 2.005.
    const result = await catalog(ctx.auth, JAN);

    expect(result.balance).toEqual({
      availableMicropoints: 2000,
      nextExpiration: { micropoints: 1000, expiresAt: '2027-03-05T15:00:00.000Z' },
    });
    expect(result.freeModels).toBe('free_quota');
    expect(result.models.map((m) => m.id)).toEqual([
      ctx.free.claude,
      ctx.free.gpt,
      ctx.free.gemini,
    ]);

    // A sobra paga os modelos do Free, pelo pacote que vence antes, sem cota.
    const response = await send(ctx.auth, ctx.free.gpt, JAN, 150);
    expect(response.status).toBe(200);
    expect(await balances(ctx.uid)).toEqual({
      lots: { '2026-12': 850, '2027-01': 1000 },
      topup: 0,
      freeQuota: undefined,
    });
  });

  it('pacote vencido ainda sem baixa não conta para o gatilho', async () => {
    const ctx = await proSubscriber({ proAllowance: 1000 });
    const plan = await readPlan(db, 'pro');
    // Estado entre o vencimento e o próximo passe de baixa: 5.000 µpts num
    // pacote vencido e 1.000 num vigente. O saldo escalar (6.000) cobriria a
    // menor mensagem do Pro (2.005); o disponível da #91 (1.000) não cobre.
    await db.runTransaction((tx) => {
      writeWallet(tx, db, ctx.uid, {
        franchiseMicropoints: 6000,
        franchiseLots: [
          {
            id: '2026-10',
            kind: 'monthly',
            micropoints: 5000,
            expiresAtMs: new Date('2027-01-05T15:00:00Z').getTime(),
            writeOffs: 0,
          },
          {
            id: '2026-11',
            kind: 'monthly',
            micropoints: 1000,
            expiresAtMs: new Date('2027-02-05T15:00:00Z').getTime(),
            writeOffs: 0,
          },
        ],
        topupMicropoints: 0,
        heldMicropoints: 0,
      });
      return Promise.resolve();
    });

    const active = await resolveActiveModels(db, {
      uid: ctx.uid,
      planId: 'pro',
      plan,
      now: JAN_10,
    });

    expect(active.mode).toBe('free_quota');
    expect(active.models.map((m) => m.id)).toEqual([
      ctx.free.claude,
      ctx.free.gpt,
      ctx.free.gemini,
    ]);
  });

  it('downgrade de Pro para Free com pacotes: modelos do Free e consumo cota diária, FIFO e recarga', async () => {
    const ctx = await proSubscriber({ proAllowance: 400, freeAllowance: 300 });
    await catalog(ctx.auth, DEC);
    await catalog(ctx.auth, JAN);
    await db.doc(`users/${ctx.uid}`).update({ planId: 'free' });
    await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: 1000 });

    const result = await catalog(ctx.auth, JAN_10);

    expect(result.planId).toBe('free');
    expect(result.freeModels).toBeNull();
    expect(result.models.map((m) => m.id)).toEqual([
      ctx.free.claude,
      ctx.free.gpt,
      ctx.free.gemini,
    ]);
    expect(result.balance.availableMicropoints).toBe(300 + 400 + 400 + 1000);
    expect((await send(ctx.auth, ctx.pro.gpt, JAN_10, 250)).status).toBe(403);

    // Cada envio custa 250 µpts: primeiro a franquia do dia (cota diária do
    // Free), depois os pacotes mensais do Pro em FIFO e por último a recarga.
    const steps = [
      { '2027-01-10': 50, '2026-12': 400, '2027-01': 400, topup: 1000 },
      { '2027-01-10': 0, '2026-12': 200, '2027-01': 400, topup: 1000 },
      { '2027-01-10': 0, '2026-12': 0, '2027-01': 350, topup: 1000 },
      { '2027-01-10': 0, '2026-12': 0, '2027-01': 100, topup: 1000 },
      { '2027-01-10': 0, '2026-12': 0, '2027-01': 0, topup: 850 },
    ];
    for (const { topup, ...lots } of steps) {
      expect((await send(ctx.auth, ctx.free.gpt, JAN_10, 250)).status).toBe(200);
      const after = await balances(ctx.uid);
      expect({ lots: after.lots, topup: after.topup }).toEqual({
        lots: expect.objectContaining(lots) as unknown,
        topup,
      });
    }
  });
});
