import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { catalogResponseSchema, servicePausedErrorSchema, type PlanId } from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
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
import { fakePng } from '../testing/generated-images';
import {
  contentChunk,
  controlledSse,
  imageResponse,
  sseResponse,
  usageChunk,
} from '../testing/openrouter';
import { fakeClassifier } from '../testing/safety';
import { clearSpend, seedSpend, spendOf } from '../testing/spend';

/** Limite global de gasto diário (#132) nas rotas do chat. */
const db = testDb();
const NOW = new Date('2031-05-10T18:00:00Z');
const DAY = '2031-05-10';
const NEXT_DAY = new Date('2031-05-11T03:00:00Z');
const RESETS_AT = '2031-05-11T03:00:00.000Z';
const USD = 1_000_000_000;

beforeEach(async () => {
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  await Promise.all([clearSpend(db, DAY), clearSpend(db, '2031-05-11')]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(planId: PlanId) {
  const modelId = await seedChat(db);
  for (const paid of ['plus', 'pro']) {
    await db.doc(`plans/${paid}`).set({ ...TEST_PLAN, models: { gpt: modelId } });
  }
  const imageModelId = await seedImageModel(db);
  const user = await chatUser(db, planId);
  if (planId !== 'free') {
    await creditTopUp(db, { uid: user.uid, eventId: randomUUID(), micropoints: 50_000_000 });
  }
  return { ...user, modelId, imageModelId };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function post(
  ctx: Ctx,
  path: '/messages' | '/images',
  fetch: typeof globalThis.fetch,
  options: { now?: Date; imageTimeoutMs?: number } = {},
) {
  const classifier = fakeClassifier(['allow']);
  const { now = NOW, imageTimeoutMs } = options;
  const response = request(
    chatApp(db, {
      fetch,
      safetyFetch: classifier.fetch,
      now: () => now,
      imageModelId: ctx.imageModelId,
      ...(imageTimeoutMs === undefined ? {} : { imageTimeoutMs }),
    }),
  )
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send(
      path === '/images'
        ? { requestId: randomUUID(), prompt: 'Um gato' }
        : { requestId: randomUUID(), modelId: ctx.modelId, content: 'Olá' },
    );
  return { response, classifier };
}

const reply = () =>
  vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() =>
      Promise.resolve(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))])),
    );

const image = (options: Parameters<typeof imageResponse>[0] = {}) =>
  vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(imageResponse({ bytes: fakePng(), ...options })));

async function traces(uid: string) {
  const [reservations, conversations, quota, wallet] = await Promise.all([
    db.collection('reservations').where('uid', '==', uid).get(),
    db.collection('conversations').where('uid', '==', uid).get(),
    db.doc(`imageQuotas/${uid}`).get(),
    readWallet(db, uid),
  ]);
  return {
    reservations: reservations.size,
    conversations: conversations.size,
    imageQuota: quota.exists,
    held: wallet.heldMicropoints,
  };
}

const UNTOUCHED = { reservations: 0, conversations: 0, imageQuota: false, held: 0 };

describe('corte no envio', () => {
  it.each([
    ['nível 1', 10, 'free', '/messages', 'free'],
    ['nível 1', 10, 'free', '/images', 'free'],
    ['nível 2', 30, 'free', '/messages', 'all'],
    ['nível 2', 30, 'plus', '/messages', 'all'],
    ['nível 2', 30, 'plus', '/images', 'all'],
  ] as const)(
    '%s (US$ %i): %s em %s recusa sem reservar, classificar nem chamar a OpenRouter',
    async (_level, usd, planId, path, scope) => {
      const ctx = await setup(planId);
      await seedSpend(db, NOW, usd * USD);
      const fetch = vi.fn<typeof globalThis.fetch>();

      const { response, classifier } = post(ctx, path, fetch);
      const result = await response;

      expect(result.status).toBe(429);
      expect(servicePausedErrorSchema.parse(result.body)).toMatchObject({
        code: 'SERVICE_PAUSED',
        scope,
        resumesAt: RESETS_AT,
      });
      expect(result.get('Retry-After')).toBe(String(9 * 3600));
      expect(fetch).not.toHaveBeenCalled();
      expect(classifier.fetch).not.toHaveBeenCalled();
      expect(await traces(ctx.uid)).toEqual(UNTOUCHED);
    },
  );

  it.each([
    [10, 'plus', '/messages'],
    [10, 'plus', '/images'],
    [10, 'pro', '/images'],
    [29.99, 'plus', '/messages'],
    [29.99, 'plus', '/images'],
    [29.99, 'pro', '/images'],
  ] as const)(
    'com US$ %d gastos, o plano %s segue em %s: entrega e cobra do saldo',
    async (usd, planId, path) => {
      const ctx = await setup(planId);
      const before = (await readWallet(db, ctx.uid)).topupMicropoints;
      await seedSpend(db, NOW, usd * USD);
      const result = await post(ctx, path, path === '/images' ? image() : reply()).response;

      expect(result.status).toBe(200);
      expect(result.text).toContain('"type":"done"');
      const usage = await db
        .collection(`users/${ctx.uid}/ledger`)
        .where('type', '==', 'usage')
        .get();
      expect(usage.size).toBe(1);
      expect(usage.docs[0]?.get('amountMicropoints')).toBeLessThan(0);
      const wallet = await readWallet(db, ctx.uid);
      expect(wallet.heldMicropoints).toBe(0);
      expect(wallet.topupMicropoints).toBeLessThanOrEqual(before);
    },
  );

  it('depois da meia-noite de Brasília, o envio volta', async () => {
    const ctx = await setup('free');
    await seedSpend(db, NOW, 30 * USD);
    const result = await post(ctx, '/messages', reply(), { now: NEXT_DAY }).response;
    expect(result.status).toBe(200);
  });

  it('a mensagem que começou antes do corte termina e é entregue', async () => {
    const ctx = await setup('free');
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
      await seedSpend(db, NOW, 30 * USD);
      return sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]);
    });
    const result = await post(ctx, '/messages', fetch).response;
    expect(result.text).toContain('"type":"done"');
    expect(await spendOf(db, DAY)).toBeGreaterThan(30 * USD);
  });
});

describe('gasto contado nas rotas', () => {
  it('texto: o custo real, com a política absorvida', async () => {
    const ctx = await setup('free');
    await post(ctx, '/messages', reply()).response;
    expect(await spendOf(db, DAY)).toBe(Math.round(userCostUsd(150) * 1e9));
  });

  it('imagem paga e imagem grátis do dia contam o custo real', async () => {
    const paid = await setup('plus');
    await post(paid, '/images', image()).response;
    expect(await spendOf(db, DAY)).toBe(1_300_000);

    const free = await setup('free');
    await post(free, '/images', image()).response;
    expect(await spendOf(db, DAY)).toBe(2_600_000);
  });

  it('imagem grátis cobrada e não entregue também conta', async () => {
    const free = await setup('free');
    await post(free, '/images', image({ data: [] })).response;
    expect(await spendOf(db, DAY)).toBe(1_300_000);
  });

  it.each(['free', 'plus'] as const)(
    '%s: imagem entregue sem custo nem geração conta o pior caso',
    async (planId) => {
      const ctx = await setup(planId);
      await post(ctx, '/images', image({ usage: false, generationId: null })).response;
      expect(await spendOf(db, DAY)).toBeGreaterThan(2_000_000);
    },
  );

  it.each(['free', 'plus'] as const)(
    '%s: resposta sem imagem, custo nem geração conta o pior caso',
    async (planId) => {
      const ctx = await setup(planId);
      const fetch = image({ data: [], usage: false, generationId: null });
      await post(ctx, '/images', fetch).response;
      expect(await spendOf(db, DAY)).toBeGreaterThan(2_000_000);
    },
  );

  it.each(['free', 'plus'] as const)(
    '%s: imagem que passou do prazo pode ter sido cobrada e conta o pior caso',
    async (planId) => {
      const ctx = await setup(planId);
      const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        });
      });
      await post(ctx, '/images', fetch, { imageTimeoutMs: 20 }).response;
      expect(await spendOf(db, DAY)).toBeGreaterThan(2_000_000);
    },
  );

  it.each(['free', 'plus'] as const)(
    '%s: erro da OpenRouter na imagem não conta',
    async (planId) => {
      const ctx = await setup(planId);
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response('{"error":{"message":"x"}}', { status: 500 }));
      await post(ctx, '/images', fetch).response;
      expect(await spendOf(db, DAY)).toBe(0);
    },
  );

  it('texto interrompido no meio conta o pior caso', async () => {
    const ctx = await setup('free');
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      const sse = controlledSse(init?.signal);
      sse.push(contentChunk('Oi'));
      // Fecha sem `usage`: o custo fica pendente.
      sse.end();
      return Promise.resolve(sse.response);
    });
    await post(ctx, '/messages', fetch).response;
    const [reservation] = (await db.collection('reservations').where('uid', '==', ctx.uid).get())
      .docs;
    expect(reservation?.get('status')).toBe('pending_cost');
    expect(await spendOf(db, DAY)).toBe(
      (reservation?.get('worstCaseNanoUsd') as number) +
        (reservation?.get('absorbedNanoUsd') as number),
    );
  });
});

describe('GET /catalog', () => {
  async function pause(planId: PlanId, usd: number) {
    const ctx = await setup(planId);
    if (usd > 0) await seedSpend(db, NOW, usd * USD);
    const response = await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', ctx.auth);
    expect(response.status).toBe(200);
    return catalogResponseSchema.parse(response.body).pause;
  }

  it.each([
    ['free', 0, null],
    ['free', 10, { scope: 'free', resumesAt: RESETS_AT }],
    ['plus', 10, null],
    ['plus', 29.99, null],
    ['plus', 30, { scope: 'all', resumesAt: RESETS_AT }],
  ] as const)('%s com US$ %d gastos: pause %j', async (planId, usd, expected) => {
    expect(await pause(planId, usd)).toEqual(expected);
  });
});
