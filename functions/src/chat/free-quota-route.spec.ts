import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { catalogResponseSchema, streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
import { reservationRef } from '../billing/reservation';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  TEST_PLAN,
  testModel,
  userCostUsd,
} from '../testing/chat';
import { seedConversionRate, testDb } from '../testing/firestore';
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

/** Um Plus sem modelo em comum com os outros, para o Pro não herdar o de outro teste (#102). */
async function seedPlus(): Promise<void> {
  await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: 'plus-ausente' } });
}

/** Ids do plano e do Free, por marca; com o mesmo preço, o do plano vem antes (#102). */
function ownAndFree(ctx: {
  own: Record<(typeof BRANDS)[number], string>;
  free: Record<(typeof BRANDS)[number], string>;
}): string[] {
  return BRANDS.flatMap((brand) => [ctx.own[brand], ctx.free[brand]]);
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
  await seedPlus();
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
      expect(result.freeModels).toBe('free_quota');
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
      expect(await readWallet(db, ctx.uid)).toMatchObject({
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

  it('com saldo do plano: catálogo do plano e do Free, e o modelo do Free sai do saldo do plano (#102)', async () => {
    const ctx = await plusSubscriber(50_000_000);

    const result = await catalog(ctx.auth);
    const response = await send(ctx.auth, ctx.freeModelId, reply());

    expect(result.freeModels).toBeNull();
    expect(result.models.map((m) => m.id)).toEqual(ownAndFree(ctx));
    expect(response.status).toBe(200);
    expect(await readWallet(db, ctx.uid)).toMatchObject({
      franchiseMicropoints: 50_000_000 - 150,
      heldMicropoints: 0,
    });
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
    expect((await catalog(ctx.auth)).freeModels).toBe('free_quota');
    await db.doc('plans/plus').update({ allowanceNanoUsd: 50_000_000 });
    const nextMonth = new Date('2027-01-04T18:00:00Z');

    const result = await catalog(ctx.auth, nextMonth);
    const response = await send(ctx.auth, ctx.planModelId, reply(), nextMonth);

    expect(result.freeModels).toBeNull();
    expect(result.models.map((m) => m.id)).toEqual(ownAndFree(ctx));
    expect(response.status).toBe(200);
  });

  it('volta aos modelos do plano depois de uma recarga, que paga o envio', async () => {
    const ctx = await plusSubscriber(0);
    expect((await send(ctx.auth, ctx.freeModelId, reply())).status).toBe(200);
    await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: 10_000 });

    const result = await catalog(ctx.auth);
    const freeResponse = await send(ctx.auth, ctx.freeModelId, reply());
    const planResponse = await send(ctx.auth, ctx.planModelId, reply());

    expect(result.freeModels).toBeNull();
    expect(result.models.map((m) => m.id)).toEqual(ownAndFree(ctx));
    expect(freeResponse.status).toBe(200);
    expect(planResponse.status).toBe(200);
    const wallet = await readWallet(db, ctx.uid);
    // A recarga paga os dois, inclusive o do Free (#102); a sobra da cota não é tocada.
    expect(wallet.topupMicropoints).toBe(10_000 - 300);
    expect(wallet.freeQuotaMicropoints).toBe(QUOTA - 150);
  });

  it('Free não recebe cota extra: segue só com a própria franquia', async () => {
    const modelId = await seedChat(db, { plan: { ...TEST_PLAN, allowanceNanoUsd: 0 } });
    const { uid, auth } = await chatUser(db);

    const response = await send(auth, modelId);

    expect(response.status).toBe(402);
    const quota = await db.doc(`users/${uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
    expect((await catalog(auth)).freeModels).toBeNull();
  });
});

/** Preço por milhão de tokens em nano-USD, como no seed do emulador (#92). */
const REAL = {
  free: {
    maxTokens: 1024,
    models: {
      claude: [100_000_000, 500_000_000],
      gpt: [100_000_000, 400_000_000],
      gemini: [100_000_000, 400_000_000],
    },
  },
  plus: {
    maxTokens: 2048,
    models: {
      claude: [100_000_000, 500_000_000],
      gpt: [400_000_000, 1_600_000_000],
      gemini: [250_000_000, 1_500_000_000],
    },
  },
  pro: {
    maxTokens: 8192,
    models: {
      claude: [4_000_000_000, 20_000_000_000],
      gpt: [8_000_000_000, 40_000_000_000],
      gemini: [3_000_000_000, 15_000_000_000],
    },
  },
} as const;

/** US$ 0,0005 de custo real: passa da política absorvida e cabe no pior caso do Free. */
function realReply() {
  return vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(0.0005)]));
}

/** Planos e modelos com os valores reais e o fator 2857, sem franquia paga. */
async function realSubscriber(planId: 'plus' | 'pro') {
  await seedChat(db);
  await seedConversionRate(db, 'rate-92-real', 2857);
  await seedPlus();
  const ids: Record<string, Record<string, string>> = {};
  for (const key of ['free', planId] as const) {
    ids[key] = {};
    for (const [brand, [prompt, completion]] of Object.entries(REAL[key].models)) {
      const id = `${key}-${brand}-${randomUUID()}`;
      await db
        .doc(`models/${id}`)
        .set(
          testModel({ promptNanoUsdPerMTokens: prompt, completionNanoUsdPerMTokens: completion }),
        );
      ids[key][brand] = id;
    }
    await db.doc(`plans/${key}`).set({
      ...TEST_PLAN,
      contextTokens: 16_000,
      maxTokens: REAL[key].maxTokens,
      allowanceNanoUsd: key === 'free' ? 10_500_525 : 0,
      models: ids[key],
    });
  }
  const user = await chatUser(db, planId);
  return { ...user, free: ids['free'] ?? {}, own: ids[planId] ?? {} };
}

describe('gatilho da cota do Free pelo pior caso mínimo dos modelos acessíveis (#102)', () => {
  // Menor mensagem (5 tokens de entrada) no GPT-4.1 Nano com o max_tokens do
  // plano: ≈ 9,4 pontos no Pro (8.192) e ≈ 2,3 no Plus (2.048).
  it.each([
    ['pro', 9_000_000],
    ['plus', 2_000_000],
  ] as const)(
    '%s com %i micropontos pagos, sem caber nada, usa o conjunto do Free e envia',
    async (planId, paid) => {
      const ctx = await realSubscriber(planId);
      await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: paid });

      const result = await catalog(ctx.auth);
      const response = await send(ctx.auth, ctx.free['gpt'] ?? '', realReply());

      expect(result.freeModels).toBe('free_quota');
      expect(result.models.map((m) => m.id)).toEqual([
        ctx.free['claude'],
        ctx.free['gpt'],
        ctx.free['gemini'],
      ]);
      expect(response.status).toBe(200);
    },
  );

  // Fator 1000; plano com max_tokens 100 e modelo de 1/2 nUSD por token:
  // pior caso mínimo = 5 × 1 + 100 × 2 = 205 micropontos.
  it.each([
    [205, false],
    [204, true],
  ])('saldo pago de %i micropontos: conjunto do Free = %s', async (allowance, free) => {
    const ctx = await subscriber('plus', allowance);

    const result = await catalog(ctx.auth);

    expect(result.freeModels).toBe(free ? 'free_quota' : null);
    expect(result.models.map((m) => m.id)).toContain(free ? ctx.freeModelId : ctx.planModelId);
    const response = await send(ctx.auth, ctx.planModelId, reply());
    expect(response.status).toBe(free ? 403 : 200);
  });

  // Plus com max_tokens 1.000: mínimo = 5 + 1.000 × 2 = 2.005, também no
  // modelo do Free pago pelo saldo do plano, que usa os limites do plano.
  it.each([
    [2005, null],
    [2004, 'free_quota'],
    [204, 'free_quota'],
  ] as const)('saldo pago de %i micropontos: motivo %s', async (allowance, reason) => {
    const ctx = await subscriber('plus', allowance);
    await db.doc('plans/plus').update({ maxTokens: 1000 });

    expect((await catalog(ctx.auth)).freeModels).toBe(reason);
  });

  it('o Pro com 9 pontos volta ao plano depois de uma recarga que cobre o mínimo', async () => {
    const ctx = await realSubscriber('pro');
    await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: 9_000_000 });
    expect((await catalog(ctx.auth)).freeModels).toBe('free_quota');
    await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: 1_000_000 });

    const result = await catalog(ctx.auth);

    expect(result.freeModels).toBeNull();
    expect(result.models.map((m) => m.id)).toEqual(
      BRANDS.flatMap((brand) => [ctx.own[brand], ctx.free[brand]]),
    );
  });
});

describe('no conjunto do Free valem os limites do Free (#92, revisão)', () => {
  /** Free com max_tokens 100 e contexto 1.000; Pro com 1.000 e 64 mil. */
  async function proAndFreeUsers() {
    await seedChat(db);
    const free = await brandModels('free');
    const own = await brandModels('pro');
    await seedPlus();
    await db
      .doc('plans/free')
      .set({ ...TEST_PLAN, maxTokens: 100, contextTokens: 1000, models: free });
    await db.doc('plans/pro').set({
      ...TEST_PLAN,
      maxTokens: 1000,
      contextTokens: 64_000,
      allowanceNanoUsd: 0,
      models: own,
    });
    return { free, pro: await chatUser(db, 'pro'), freeUser: await chatUser(db) };
  }

  async function sendWith(auth: string, uid: string, modelId: string) {
    const requestId = randomUUID();
    const bodies: { max_tokens?: number }[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as { max_tokens?: number });
      return Promise.resolve(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));
    });
    const response = await request(chatApp(db, { fetch, now: () => NOW }))
      .post('/messages')
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId, modelId, content: 'Olá' });
    expect(response.status).toBe(200);
    const reservation = (await reservationRef(db, uid, requestId).get()).data();
    return {
      held: reservation?.['heldMicropoints'] as number,
      worstCase: reservation?.['worstCaseNanoUsd'] as number,
      maxTokens: bodies[0]?.max_tokens,
    };
  }

  it('a reserva e a chamada do Pro na cota do Free têm o tamanho das do usuário Free', async () => {
    const ctx = await proAndFreeUsers();

    const asFree = await sendWith(ctx.freeUser.auth, ctx.freeUser.uid, ctx.free.gpt);
    const asPro = await sendWith(ctx.pro.auth, ctx.pro.uid, ctx.free.gpt);

    expect(asPro).toEqual(asFree);
    expect(asPro.maxTokens).toBe(100);
  });

  it('o catálogo do Pro na cota do Free leva o contexto do Free', async () => {
    const ctx = await proAndFreeUsers();

    const result = await catalog(ctx.pro.auth);

    expect(result.freeModels).toBe('free_quota');
    expect(result.models.map((m) => m.contextTokens)).toEqual([1000, 1000, 1000]);
  });

  it('o envio do Pro na cota do Free recusa contexto acima do limite do Free', async () => {
    const ctx = await proAndFreeUsers();
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await request(chatApp(db, { fetch, now: () => NOW }))
      .post('/messages')
      .set('Authorization', ctx.pro.auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId: randomUUID(), modelId: ctx.free.gpt, content: 'x'.repeat(8_000) });

    expect((response.body as { code: string }).code).toBe('CONTEXT_TOO_LONG');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('o Plus com 2 pontos paga o modelo do Free com a sobra, sem receber a cota', async () => {
    const ctx = await realSubscriber('plus');
    await creditTopUp(db, { uid: ctx.uid, eventId: `evt-${randomUUID()}`, micropoints: 2_000_000 });

    const response = await send(ctx.auth, ctx.free['gpt'] ?? '', realReply());

    expect(response.status).toBe(200);
    const wallet = await readWallet(db, ctx.uid);
    expect(wallet.topupMicropoints).toBeLessThan(2_000_000);
    expect(wallet.freeQuotaMicropoints).toBeUndefined();
    const quota = await db.doc(`users/${ctx.uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
  });
});
