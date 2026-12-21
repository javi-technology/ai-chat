import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { catalogResponseSchema, type Brand, type PlanId } from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
import { reservationRef } from '../billing/reservation';
import { BROWSER_UA, chatApp, chatUser, testModel, userCostUsd } from '../testing/chat';
import { seedConversionRate, testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';
import { seedEmulator } from '../testing/seed-emulator';

/**
 * Seleção voluntária de modelos de planos inferiores (#102), com os planos e
 * os modelos decididos na #92 (`seedEmulator`, fator 2857): o Claude Haiku 5.5
 * e o Gemini 3.1 Flash Lite (#125) são do Free e do Plus.
 */
const db = testDb();
const NOW = new Date('2026-12-03T18:00:00Z');
const DAY = '2026-12-03';

const FREE = ['claude-haiku-5-5', 'gpt-4-1-nano', 'gemini-3-1-flash-lite'];

beforeEach(async () => {
  await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });
});

/** Usuário do plano com `paid` micropontos de recarga e sem franquia mensal. */
async function userWith(planId: PlanId, paid?: number) {
  const user = await chatUser(db, planId);
  if (paid !== undefined) {
    await db.doc(`plans/${planId}`).update({ allowanceNanoUsd: 0 });
    if (paid > 0) {
      await creditTopUp(db, { uid: user.uid, eventId: `evt-${randomUUID()}`, micropoints: paid });
    }
  }
  return user;
}

async function catalog(auth: string) {
  const response = await request(chatApp(db, { now: () => NOW }))
    .get('/catalog')
    .set('Authorization', auth);
  expect(response.status).toBe(200);
  return catalogResponseSchema.parse(response.body);
}

async function byBrand(auth: string) {
  const { models } = await catalog(auth);
  const ids = (brand: Brand) => models.filter((m) => m.brand === brand).map((m) => m.id);
  return { claude: ids('claude'), gpt: ids('gpt'), gemini: ids('gemini') };
}

async function send(
  user: { uid: string; auth: string },
  modelId: string,
  content = 'Olá',
  costUsd = 0.0005,
) {
  const requestId = randomUUID();
  const bodies: { model?: string; max_tokens?: number }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as (typeof bodies)[number]);
    return Promise.resolve(sseResponse([contentChunk('Oi'), ...usageChunk(costUsd)]));
  });
  const response = await request(chatApp(db, { fetch, now: () => NOW }))
    .post('/messages')
    .set('Authorization', user.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, modelId, content });
  return {
    status: response.status,
    body: response.body as { code?: string; alternativeModels?: string[] },
    requestId,
    fetch,
    upstream: bodies[0],
  };
}

describe('catálogo por plano com os planos inferiores (#102)', () => {
  it('Pro vê Pro, Plus e Free dentro de cada marca, do mais caro para o mais barato', async () => {
    const user = await userWith('pro');

    expect(await byBrand(user.auth)).toEqual({
      // O Haiku e o Gemini 3.1 Flash Lite são do Plus e do Free: aparecem uma vez só.
      claude: ['claude-opus-5-5', 'claude-haiku-5-5'],
      gpt: ['gpt-6-3-astra', 'gpt-4-1-mini', 'gpt-4-1-nano'],
      gemini: ['gemini-4-neon', 'gemini-3-1-flash-lite'],
    });
  });

  it('Plus vê Plus e Free, sem repetir o Haiku e o Gemini e sem modelo do Pro', async () => {
    const user = await userWith('plus');

    expect(await byBrand(user.auth)).toEqual({
      claude: ['claude-haiku-5-5'],
      gpt: ['gpt-4-1-mini', 'gpt-4-1-nano'],
      gemini: ['gemini-3-1-flash-lite'],
    });
  });

  it('Free vê só os modelos do Free', async () => {
    const user = await userWith('free');

    const result = await catalog(user.auth);

    expect(result.models.map((m) => m.id)).toEqual(FREE);
    expect(result.freeModels).toBeNull();
  });

  it('as marcas ficam juntas, na ordem Claude, GPT e Gemini, sem dizer o plano do modelo', async () => {
    const user = await userWith('pro');

    const response = await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', user.auth);

    const { models } = response.body as { models: Record<string, unknown>[] };
    expect(models.map((m) => m['brand'])).toEqual([
      'claude',
      'claude',
      'gpt',
      'gpt',
      'gpt',
      'gemini',
      'gemini',
    ]);
    for (const model of models) {
      expect(Object.keys(model).sort()).toEqual([
        'acceptsImages',
        'brand',
        'contextTokens',
        'id',
        'indicativeMicropoints',
      ]);
    }
  });

  it('ordena pelo custo, não pelo plano: o modelo do Free mais caro vem antes', async () => {
    await db.doc('models/gpt-4-1-nano').update({ completionNanoUsdPerMTokens: 90_000_000_000 });
    const user = await userWith('pro');

    expect((await byBrand(user.auth)).gpt).toEqual([
      'gpt-4-1-nano',
      'gpt-6-3-astra',
      'gpt-4-1-mini',
    ]);
  });

  it('com o mesmo custo, o plano mais alto vem antes, sempre na mesma ordem', async () => {
    for (const id of ['gpt-4-1-nano', 'gpt-4-1-mini', 'gpt-6-3-astra']) {
      await db.doc(`models/${id}`).set(testModel());
    }
    const user = await userWith('pro');

    expect((await byBrand(user.auth)).gpt).toEqual([
      'gpt-6-3-astra',
      'gpt-4-1-mini',
      'gpt-4-1-nano',
    ]);
  });

  it('o contexto de todos segue o plano do assinante, não o do modelo inferior', async () => {
    const user = await userWith('pro');

    const { models } = await catalog(user.auth);

    const own = models.find((m) => m.id === 'gpt-6-3-astra')?.contextTokens;
    expect(own).toBeGreaterThan(4000);
    expect(new Set(models.map((m) => m.contextTokens))).toEqual(new Set([own]));
  });

  it('modelo inferior oculto sai da lista; os outros ficam', async () => {
    await db.doc('models/gpt-4-1-mini').update({ hidden: true });
    const user = await userWith('pro');

    expect((await byBrand(user.auth)).gpt).toEqual(['gpt-6-3-astra', 'gpt-4-1-nano']);
  });

  it('plans/plus ilegível: o Pro segue com os modelos do Pro e do Free', async () => {
    await db.doc('plans/plus').delete();
    const user = await userWith('pro');

    expect(await byBrand(user.auth)).toEqual({
      claude: ['claude-opus-5-5', 'claude-haiku-5-5'],
      gpt: ['gpt-6-3-astra', 'gpt-4-1-nano'],
      gemini: ['gemini-4-neon', 'gemini-3-1-flash-lite'],
    });
  });

  it('plans/free ilegível: o Pro segue com os modelos do Pro e do Plus, sem cota', async () => {
    await db.doc('plans/free').delete();
    const user = await userWith('pro', 0);

    const result = await catalog(user.auth);

    expect(result.freeModels).toBeNull();
    expect(result.models.map((m) => m.id)).toContain('gpt-4-1-mini');
    expect(result.models.map((m) => m.id)).not.toContain('gpt-4-1-nano');
  });
});

describe('envio com modelo de plano inferior (#102)', () => {
  it.each([
    ['pro', 'gpt-6-3-astra'],
    ['pro', 'gpt-4-1-mini'],
    ['pro', 'gpt-4-1-nano'],
    ['plus', 'gpt-4-1-mini'],
    ['plus', 'gpt-4-1-nano'],
    ['free', 'gpt-4-1-nano'],
  ] as const)('%s envia com %s', async (planId, modelId) => {
    const user = await userWith(planId);

    const sent = await send(user, modelId);

    expect(sent.status).toBe(200);
    expect(sent.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['plus', 'gpt-6-3-astra'],
    ['free', 'gpt-4-1-mini'],
    ['free', 'gpt-6-3-astra'],
  ] as const)('%s com %s, de plano superior: 403 MODEL_NOT_IN_PLAN', async (planId, modelId) => {
    const user = await userWith(planId);

    const sent = await send(user, modelId);

    expect(sent.status).toBe(403);
    expect(sent.body.code).toBe('MODEL_NOT_IN_PLAN');
    expect(sent.fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, user.uid)).heldMicropoints).toBe(0);
  });

  it('debita o custo real do saldo do plano, sem cota do Free', async () => {
    // Fator 1000 (1 nUSD = 1 microponto) e preço que não cobra a política de sistema a mais.
    await seedConversionRate(db, 'rate-102', 1000);
    await db.doc('models/gpt-4-1-nano').set(testModel());
    const user = await userWith('pro');
    await catalog(user.auth);
    const before = (await readWallet(db, user.uid)).franchiseMicropoints;

    const sent = await send(user, 'gpt-4-1-nano', 'Olá', userCostUsd(150));

    expect(sent.status).toBe(200);
    const wallet = await readWallet(db, user.uid);
    expect(before - wallet.franchiseMicropoints).toBe(150);
    expect(wallet.heldMicropoints).toBe(0);
    expect(wallet.freeQuotaMicropoints).toBeUndefined();
    const quota = await db.doc(`users/${user.uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.exists).toBe(false);
    const usage = await db
      .collection(`users/${user.uid}/ledger`)
      .where('requestId', '==', sent.requestId)
      .get();
    expect(usage.docs.map((d) => d.get('amountMicropoints') as number)).toEqual([-150]);
    const reservation = (await reservationRef(db, user.uid, sent.requestId).get()).data();
    expect(reservation?.['freeQuotaAllowed']).toBe(false);
  });

  it('usa o max_tokens e o contexto do plano do assinante', async () => {
    const pro = await userWith('pro');

    // ~6.000 tokens: acima do contexto do Free (4.000), dentro do Pro.
    const sent = await send(pro, 'gpt-4-1-nano', 'x'.repeat(18_000));

    expect(sent.status).toBe(200);
    expect(sent.upstream).toMatchObject({ model: 'openai/gpt-4.1-nano', max_tokens: 8192 });
  });
});

describe('sem rebaixamento automático (#102)', () => {
  // Pior caso mínimo no Pro: Gemini 4 Neon ≈ 351 pontos; GPT-4.1 Nano ≈ 9,4.
  it('Pro com 100 pontos continua vendo os modelos do Pro, sem aviso', async () => {
    const user = await userWith('pro', 100_000_000);

    const result = await catalog(user.auth);

    expect(result.freeModels).toBeNull();
    expect(result.models).toHaveLength(7);
  });

  it('modelo caro demais para o saldo: 402 com as alternativas dos planos inferiores, da mais barata', async () => {
    const user = await userWith('pro', 100_000_000);

    const sent = await send(user, 'claude-opus-5-5');

    expect(sent.status).toBe(402);
    expect(sent.body.code).toBe('INSUFFICIENT_BALANCE');
    expect(sent.body.alternativeModels?.slice().sort()).toEqual([
      'claude-haiku-5-5',
      'gemini-3-1-flash-lite',
      'gpt-4-1-mini',
      'gpt-4-1-nano',
    ]);
    expect(sent.body.alternativeModels?.at(-1)).toBe('gpt-4-1-mini');
    expect(sent.fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, user.uid)).freeQuotaMicropoints).toBeUndefined();
  });

  it('as alternativas são só as que cabem no saldo', async () => {
    // Nano ≈ 9,4 pontos e Haiku ≈ 11,7; os do Plus (o Gemini 3.1 também é
    // do Free) passam de 30 com o max_tokens do Pro.
    const user = await userWith('pro', 15_000_000);

    const sent = await send(user, 'claude-opus-5-5');

    expect(sent.status).toBe(402);
    expect(sent.body.alternativeModels?.slice().sort()).toEqual([
      'claude-haiku-5-5',
      'gpt-4-1-nano',
    ]);
  });
});

describe('cota diária do Free só quando nada acessível cabe no saldo (#102)', () => {
  /** Pior caso da menor mensagem no Pro: 5 de entrada e 8.192 de saída no GPT-4.1 Nano, em µpts. */
  const PRO_MINIMUM = Math.ceil(((5 * 100 + 8192 * 400) * 2857) / 1000);

  it('com exatamente o mínimo do modelo mais barato acessível, segue no plano', async () => {
    const user = await userWith('pro', PRO_MINIMUM);

    expect((await catalog(user.auth)).freeModels).toBeNull();
  });

  it('um microponto abaixo do mínimo, só os modelos do Free, com os limites do Free', async () => {
    const user = await userWith('pro', PRO_MINIMUM - 1);

    const result = await catalog(user.auth);
    const refused = await send(user, 'gpt-4-1-mini');
    const sent = await send(user, 'gpt-4-1-nano');

    expect(result.freeModels).toBe('free_quota');
    expect(result.models.map((m) => m.id)).toEqual(FREE);
    expect(new Set(result.models.map((m) => m.contextTokens))).toEqual(new Set([4000]));
    expect(refused.status).toBe(403);
    expect(sent.status).toBe(200);
    expect(sent.upstream?.max_tokens).toBe(1024);
  });

  it('sem saldo nenhum, a cota do dia paga o modelo do Free', async () => {
    const user = await userWith('pro', 0);

    const sent = await send(user, 'gpt-4-1-nano');

    expect(sent.status).toBe(200);
    const quota = await db.doc(`users/${user.uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(quota.get('source')).toBe('free_quota');
    const wallet = await readWallet(db, user.uid);
    expect(wallet.freeQuotaPeriodId).toBe(DAY);
    expect(wallet.topupMicropoints).toBe(0);
  });
});
