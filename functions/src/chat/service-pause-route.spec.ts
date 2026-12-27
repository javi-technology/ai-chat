import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import {
  catalogResponseSchema,
  insufficientBalanceErrorSchema,
  servicePausedErrorSchema,
  streamEventSchema,
  type PlanId,
} from '@ai-chat/shared';
import { creditAllowance, creditTopUp, readWallet } from '../billing/credits';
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
  options: { now?: Date; imageTimeoutMs?: number; announcedFree?: boolean; content?: string } = {},
) {
  const classifier = fakeClassifier(['allow']);
  const { now = NOW, imageTimeoutMs, announcedFree, content = 'Olá' } = options;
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
        ? {
            requestId: randomUUID(),
            prompt: 'Um gato',
            ...(announcedFree === undefined ? {} : { announcedFree }),
          }
        : { requestId: randomUUID(), modelId: ctx.modelId, content },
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

/**
 * Decisão do dono (#132): no nível 1 a conta Free com saldo pago segue, só com
 * esse saldo. Param a franquia grátis e a imagem grátis do dia.
 */
describe('conta Free com saldo pago', () => {
  const TOP_UP = 50_000_000;
  const ALLOWANCE = TEST_PLAN.allowanceNanoUsd;

  async function freeWith(topUp: number) {
    const ctx = await setup('free');
    // A franquia do dia já foi concedida antes do corte.
    await creditAllowance(db, {
      uid: ctx.uid,
      periodId: DAY,
      allowanceNanoUsd: ALLOWANCE,
      now: NOW,
    });
    if (topUp > 0) {
      await creditTopUp(db, { uid: ctx.uid, eventId: randomUUID(), micropoints: topUp });
    }
    return ctx;
  }

  it.each([10, 29.99])(
    'com US$ %d gastos, o texto é atendido e cobrado só do saldo pago',
    async (usd) => {
      const ctx = await freeWith(TOP_UP);
      await seedSpend(db, NOW, usd * USD);
      const result = await post(ctx, '/messages', reply()).response;

      expect(result.status).toBe(200);
      expect(result.text).toContain('"type":"done"');
      expect(await readWallet(db, ctx.uid)).toMatchObject({
        topupMicropoints: TOP_UP - 150,
        franchiseMicropoints: ALLOWANCE,
        heldMicropoints: 0,
      });
    },
  );

  it.each([10, 29.99])(
    'com US$ %d gastos, a imagem é paga e a grátis do dia continua guardada',
    async (usd) => {
      const ctx = await freeWith(TOP_UP);
      await seedSpend(db, NOW, usd * USD);
      const result = await post(ctx, '/images', image(), { announcedFree: false }).response;

      expect(result.text).toContain('"dailyFree":false');
      expect(await readWallet(db, ctx.uid)).toMatchObject({
        topupMicropoints: TOP_UP - 1_300_000,
        franchiseMicropoints: ALLOWANCE,
        heldMicropoints: 0,
      });
      expect((await traces(ctx.uid)).imageQuota).toBe(false);
    },
  );

  it('o pacote que sobrou de um plano pago também é saldo pago', async () => {
    const ctx = await freeWith(0);
    await creditAllowance(db, {
      uid: ctx.uid,
      periodId: '2031-05',
      allowanceNanoUsd: 5_000_000,
      accumulation: { validityMonths: 3, capMultiplier: 2 },
      now: NOW,
    });
    const before = (await readWallet(db, ctx.uid)).franchiseLots ?? [];
    await seedSpend(db, NOW, 10 * USD);
    expect((await post(ctx, '/messages', reply()).response).status).toBe(200);
    const after = (await readWallet(db, ctx.uid)).franchiseLots ?? [];
    expect(after).toEqual(
      before.map((lot) =>
        lot.kind === 'monthly' ? { ...lot, micropoints: lot.micropoints - 150 } : lot,
      ),
    );
  });

  it.each([
    ['só a franquia do dia', 0],
    ['resto que não paga nem a menor mensagem', 10],
  ])('no nível 1, %s: pausa, sem usar a franquia', async (_name, topUp) => {
    for (const path of ['/messages', '/images'] as const) {
      const ctx = await freeWith(topUp);
      await clearSpend(db, DAY);
      await seedSpend(db, NOW, 10 * USD);
      const fetch = vi.fn<typeof globalThis.fetch>();
      const result = await post(ctx, path, fetch).response;
      expect(servicePausedErrorSchema.parse(result.body).scope).toBe('free');
      expect(fetch).not.toHaveBeenCalled();
      expect(await traces(ctx.uid)).toEqual(UNTOUCHED);
      expect((await readWallet(db, ctx.uid)).franchiseMicropoints).toBe(ALLOWANCE);
    }
  });

  it('no nível 1, saldo pago que não cobre a imagem: 402, sem completar com a franquia', async () => {
    // O pior caso da imagem (~2 milhões) caberia no pago mais a franquia.
    const ctx = await freeWith(1_500_000);
    await seedSpend(db, NOW, 10 * USD);
    const result = await post(ctx, '/images', vi.fn<typeof globalThis.fetch>(), {
      announcedFree: false,
    }).response;
    expect(result.status).toBe(402);
    expect(result.body).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      paidOnly: true,
      message: 'Seu saldo pago não cobre esta imagem. Recarregue para gerar.',
    });
    expect(await traces(ctx.uid)).toEqual(UNTOUCHED);
  });

  it('no nível 1, saldo pago que não cobre a mensagem: 402 diz que é o saldo pago', async () => {
    // Cobre a menor mensagem, mas não esta, que caberia com a franquia do dia.
    const ctx = await freeWith(250);
    await seedSpend(db, NOW, 10 * USD);
    const result = await post(ctx, '/messages', vi.fn<typeof globalThis.fetch>(), {
      content: 'palavra '.repeat(100),
    }).response;
    expect(result.status).toBe(402);
    expect(insufficientBalanceErrorSchema.parse(result.body)).toMatchObject({
      paidOnly: true,
      message: 'Seu saldo pago não cobre esta mensagem.',
    });
    expect(await traces(ctx.uid)).toEqual(UNTOUCHED);
  });

  it.each([
    ['anunciada como grátis', true],
    ['sem dizer o que a tela anunciou, com a grátis do dia guardada', undefined],
  ])('no nível 1, imagem %s: recusa em vez de cobrar', async (_name, announcedFree) => {
    const ctx = await freeWith(TOP_UP);
    await seedSpend(db, NOW, 10 * USD);
    const fetch = vi.fn<typeof globalThis.fetch>();
    const { response, classifier } = post(
      ctx,
      '/images',
      fetch,
      announcedFree === undefined ? {} : { announcedFree },
    );
    const result = await response;

    expect(result.status).toBe(429);
    expect(servicePausedErrorSchema.parse(result.body)).toMatchObject({
      scope: 'free',
      paidBalance: true,
      resumesAt: RESETS_AT,
      message:
        'A imagem grátis do plano Free atingiu o limite de hoje e volta à meia-noite (horário de Brasília). Nada foi cobrado.',
    });
    expect(result.get('Retry-After')).toBe(String(9 * 3600));
    expect(fetch).not.toHaveBeenCalled();
    expect(classifier.fetch).not.toHaveBeenCalled();
    expect(await traces(ctx.uid)).toEqual(UNTOUCHED);
    expect((await readWallet(db, ctx.uid)).topupMicropoints).toBe(TOP_UP);
  });

  it('catálogo anuncia a grátis com US$ 9,99 e o gasto chega a US$ 10: só cobra depois de o usuário confirmar', async () => {
    const ctx = await freeWith(TOP_UP);
    await seedSpend(db, NOW, 9.99 * USD);
    const app = chatApp(db, { now: () => NOW, imageModelId: ctx.imageModelId });
    const catalog = async () =>
      catalogResponseSchema.parse(
        (await request(app).get('/catalog').set('Authorization', ctx.auth)).body,
      ).imageGeneration;
    expect((await catalog())?.dailyFree).toEqual({ remaining: 5, limit: 5 });
    await seedSpend(db, NOW, 0.01 * USD);

    const fetch = image();
    const refused = await post(ctx, '/images', fetch).response;
    expect(servicePausedErrorSchema.parse(refused.body).paidBalance).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).topupMicropoints).toBe(TOP_UP);

    // A tela atualizada mostra o preço, e o novo envio é a confirmação.
    expect((await catalog())?.dailyFree).toBeNull();
    const paid = await post(ctx, '/images', fetch, { announcedFree: false }).response;
    expect(paid.text).toContain('"type":"done"');
    expect((await readWallet(db, ctx.uid)).topupMicropoints).toBe(TOP_UP - 1_300_000);
  });

  it('abaixo do nível 1, a imagem anunciada como grátis sai grátis', async () => {
    const ctx = await freeWith(TOP_UP);
    await seedSpend(db, NOW, 9 * USD);
    const result = await post(ctx, '/images', image(), { announcedFree: true }).response;
    expect(result.text).toContain('"dailyFree":true');
    expect((await readWallet(db, ctx.uid)).topupMicropoints).toBe(TOP_UP);
  });

  it.each([
    ['/messages', 10, true],
    ['/images', 10, true],
    ['/messages', 9, false],
    ['/images', 9, false],
  ] as const)(
    '%s com US$ %d gastos: o start avisa da franquia parada: %s',
    async (path, usd, warns) => {
      const ctx = await freeWith(TOP_UP);
      await seedSpend(db, NOW, usd * USD);
      const fetch = path === '/images' ? image() : reply();
      const result = await post(ctx, path, fetch, { announcedFree: false }).response;
      const start = streamEventSchema.parse(
        JSON.parse((/^data: (.*"type":"start".*)$/m.exec(result.text) ?? [])[1] ?? '{}'),
      );
      expect(start).toMatchObject({ type: 'start' });
      expect('pause' in start ? start.pause : undefined).toEqual(
        warns ? { scope: 'free', paidBalance: true, resumesAt: RESETS_AT } : undefined,
      );
    },
  );

  it.each(['/messages', '/images'] as const)('no nível 2, %s para mesmo assim', async (path) => {
    const ctx = await freeWith(TOP_UP);
    await seedSpend(db, NOW, 30 * USD);
    const fetch = vi.fn<typeof globalThis.fetch>();
    const result = await post(ctx, path, fetch).response;
    expect(servicePausedErrorSchema.parse(result.body).scope).toBe('all');
    expect(fetch).not.toHaveBeenCalled();
    expect(await traces(ctx.uid)).toEqual(UNTOUCHED);
    expect((await readWallet(db, ctx.uid)).topupMicropoints).toBe(TOP_UP);
  });

  it('abaixo do nível 1, a franquia do dia continua vindo antes do saldo pago', async () => {
    const ctx = await freeWith(TOP_UP);
    await seedSpend(db, NOW, 9.99 * USD);
    await post(ctx, '/messages', reply()).response;
    expect(await readWallet(db, ctx.uid)).toMatchObject({
      topupMicropoints: TOP_UP,
      franchiseMicropoints: ALLOWANCE - 150,
    });
  });
});

describe('mensagem da pausa', () => {
  it.each([
    [10, 'O uso grátis do plano Free atingiu o limite de hoje e volta'],
    [30, 'O javi-chat atingiu o limite de uso de hoje e volta a funcionar'],
  ])('com US$ %i, diz o que parou e quando volta, sem falar de dinheiro', async (usd, start) => {
    const ctx = await setup('free');
    await seedSpend(db, NOW, usd * USD);
    const result = await post(ctx, '/messages', vi.fn<typeof globalThis.fetch>()).response;
    const { message } = servicePausedErrorSchema.parse(result.body);
    expect(message).toBe(`${start} à meia-noite (horário de Brasília).`);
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
  async function catalog(planId: PlanId, usd: number, topUp = 0) {
    const ctx = await setup(planId);
    if (topUp > 0) {
      await creditTopUp(db, { uid: ctx.uid, eventId: randomUUID(), micropoints: topUp });
    }
    if (usd > 0) await seedSpend(db, NOW, usd * USD);
    const response = await request(chatApp(db, { now: () => NOW, imageModelId: ctx.imageModelId }))
      .get('/catalog')
      .set('Authorization', ctx.auth);
    expect(response.status).toBe(200);
    return catalogResponseSchema.parse(response.body);
  }

  it.each([
    ['free', 0, null],
    ['free', 10, { scope: 'free', resumesAt: RESETS_AT }],
    ['plus', 10, null],
    ['plus', 29.99, null],
    ['plus', 30, { scope: 'all', resumesAt: RESETS_AT }],
  ] as const)('%s com US$ %d gastos: pause %j', async (planId, usd, expected) => {
    expect((await catalog(planId, usd)).pause).toEqual(expected);
  });

  it('Free com saldo pago no nível 1: avisa a franquia parada, sem ela no saldo nem imagem grátis', async () => {
    const { pause, imageGeneration, balance } = await catalog('free', 10, 50_000_000);
    expect(pause).toEqual({ scope: 'free', paidBalance: true, resumesAt: RESETS_AT });
    expect(balance.availableMicropoints).toBe(50_000_000);
    // Sem contagem de grátis restantes na pausa (#151): vale o texto da #142.
    expect(imageGeneration?.dailyFree).toBeNull();
  });

  it('Free com saldo pago abaixo do nível 1: a imagem grátis segue anunciada', async () => {
    expect((await catalog('free', 9.99, 50_000_000)).imageGeneration?.dailyFree).toEqual({
      remaining: 5,
      limit: 5,
    });
  });

  it('Free com saldo pago no nível 2: pausa de todos, com a franquia ainda fora do saldo', async () => {
    const { pause, balance } = await catalog('free', 30, 50_000_000);
    expect(pause).toEqual({ scope: 'all', resumesAt: RESETS_AT });
    expect(balance.availableMicropoints).toBe(50_000_000);
  });

  it('Free sem saldo pago no nível 1: a franquia parada sai do saldo', async () => {
    expect((await catalog('free', 10)).balance.availableMicropoints).toBe(0);
    await clearSpend(db, DAY);
    expect((await catalog('free', 0)).balance.availableMicropoints).toBe(1_000_000);
  });

  it('plano pago em pausa mantém a franquia no saldo', async () => {
    const { balance } = await catalog('plus', 30);
    expect(balance.availableMicropoints).toBe(50_000_000 + TEST_PLAN.allowanceNanoUsd);
  });
});
