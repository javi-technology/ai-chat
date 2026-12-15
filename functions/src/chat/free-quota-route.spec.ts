import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';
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

/** Assinante Plus; `allowanceNanoUsd: 0` deixa o saldo do plano zerado. */
async function plusSubscriber(plusAllowanceNanoUsd: number) {
  const freeModelId = await seedChat(db);
  const plusModelId = `model-${randomUUID()}`;
  await db.doc(`models/${plusModelId}`).set(testModel({ tier: 'standard', name: 'Modelo Plus' }));
  await db.doc('plans/plus').set({
    ...TEST_PLAN,
    allowanceNanoUsd: plusAllowanceNanoUsd,
    tiers: ['basic', 'standard'],
  });
  const user = await chatUser(db, 'plus');
  return { ...user, freeModelId, plusModelId };
}

function send(auth: string, modelId: string, fetch: typeof globalThis.fetch = vi.fn()) {
  return request(chatApp(db, { fetch, now: () => NOW }))
    .post('/messages')
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), modelId, content: 'Olá' });
}

describe('cota diária do Free para o assinante que zerou (bloco 2)', () => {
  it('Plus com saldo zero envia com modelo do Free, pagando com a cota do dia', async () => {
    const ctx = await plusSubscriber(0);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));

    const response = await send(ctx.auth, ctx.freeModelId, fetch);

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1)).toEqual({ type: 'done', emptyResponse: false });
    const quota = await db.doc(`users/${ctx.uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.data()).toMatchObject({ source: 'free_quota', freeQuotaMicropoints: QUOTA });
    expect(await readWallet(db, ctx.uid)).toMatchObject({
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaMicropoints: QUOTA - 150,
      freeQuotaPeriodId: DAY,
    });
  });

  it('o mesmo assinante com modelo do Plus recebe 402 com as alternativas do Free', async () => {
    const ctx = await plusSubscriber(0);
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await send(ctx.auth, ctx.plusModelId, fetch);

    expect(response.status).toBe(402);
    expect(response.body).toMatchObject({ code: 'INSUFFICIENT_BALANCE', topupAvailable: false });
    // O emulador guarda modelos de outros testes: confere só os deste.
    const { alternativeModels } = response.body as { alternativeModels: string[] };
    expect(alternativeModels).toContain(ctx.freeModelId);
    expect(alternativeModels).not.toContain(ctx.plusModelId);
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('não concede a cota a quem ainda tem saldo do plano', async () => {
    const ctx = await plusSubscriber(50_000_000);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));

    const response = await send(ctx.auth, ctx.plusModelId, fetch);

    expect(response.status).toBe(200);
    const quota = await db.doc(`users/${ctx.uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
    expect((await readWallet(db, ctx.uid)).freeQuotaPeriodId).toBeUndefined();
  });

  it('Free não recebe cota extra: segue só com a própria franquia', async () => {
    const modelId = await seedChat(db, { plan: { ...TEST_PLAN, allowanceNanoUsd: 0 } });
    const { uid, auth } = await chatUser(db);

    const response = await send(auth, modelId);

    expect(response.status).toBe(402);
    const quota = await db.doc(`users/${uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
  });
});
