import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import type { PlanId } from '@ai-chat/shared';
import { creditTopUp } from '../billing/credits';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  seedImageModel,
  TEST_PLAN,
  userCostUsd,
} from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, imageResponse, sseResponse, usageChunk } from '../testing/openrouter';
import { fakePng } from '../testing/generated-images';
import { fakeClassifier } from '../testing/safety';

/** Plano do usuário nos registros de custo das rotas do chat (#130). */
const db = testDb();
const NOW = new Date('2026-12-21T15:00:00Z');

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(planId: PlanId) {
  const modelId = await seedChat(db);
  const plan = { ...TEST_PLAN, models: { gpt: modelId } };
  await db.doc('plans/plus').set(plan);
  await db.doc('plans/pro').set(plan);
  const user = await chatUser(db, planId);
  await creditTopUp(db, { uid: user.uid, eventId: 'evt-1', micropoints: 10_000_000 });
  return { ...user, modelId, imageModelId: await seedImageModel(db), requestId: randomUUID() };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function post(ctx: Ctx, path: string, fetch: () => Promise<Response>, body: object) {
  const app = chatApp(db, {
    fetch,
    safetyFetch: fakeClassifier(['allow', 'allow']).fetch,
    imageModelId: ctx.imageModelId,
    now: () => NOW,
  });
  return request(app)
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: ctx.requestId, ...body });
}

function generateImage(ctx: Ctx, respond = () => imageResponse({ costUsd: 0.0013 })) {
  return post(ctx, '/images', () => Promise.resolve(respond()), { prompt: 'Um gato na janela' });
}

async function planOf(path: string): Promise<unknown> {
  const doc = await db.doc(path).get();
  expect(doc.exists, path).toBe(true);
  return doc.get('planId');
}

describe('plano do usuário no custo do chat (#130)', () => {
  it.each(['free', 'plus', 'pro'] as const)('texto no %s: reserva e consumo', async (planId) => {
    const ctx = await setup(planId);

    const response = await post(
      ctx,
      '/messages',
      () => Promise.resolve(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))])),
      { modelId: ctx.modelId, content: 'Olá' },
    );

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await planOf(`reservations/${ctx.uid}_${ctx.requestId}`)).toBe(planId);
    expect(await planOf(`users/${ctx.uid}/ledger/${ctx.requestId}_usage`)).toBe(planId);
  });

  it('imagem paga: reserva, consumo e classificador guardam o plano', async () => {
    const ctx = await setup('plus');

    const response = await generateImage(ctx, () =>
      imageResponse({ bytes: fakePng(), costUsd: 0.0013 }),
    );

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await planOf(`reservations/${ctx.uid}_${ctx.requestId}`)).toBe('plus');
    expect(await planOf(`users/${ctx.uid}/ledger/${ctx.requestId}_usage`)).toBe('plus');
    expect(await planOf(`safetyCalls/${ctx.uid}_${ctx.requestId}_input`)).toBe('plus');
  });

  it('imagem paga não entregue: o estorno guarda o plano', async () => {
    const ctx = await setup('plus');

    await generateImage(ctx, () => imageResponse({ data: [], costUsd: 0.0013 }));

    expect(await planOf(`users/${ctx.uid}/ledger/${ctx.requestId}_refund`)).toBe('plus');
  });

  it('imagem grátis do dia: o registro da cota guarda o plano junto do custo', async () => {
    const ctx = await setup('free');

    await generateImage(ctx, () => imageResponse({ bytes: fakePng(), costUsd: 0.0013 }));

    const holds = (await db.doc(`imageQuotas/${ctx.uid}`).get()).get('holds') as Record<
      string,
      unknown
    >;
    expect(holds[ctx.requestId]).toMatchObject({
      status: 'used',
      costNanoUsd: 1_300_000,
      planId: 'free',
    });
  });
});
