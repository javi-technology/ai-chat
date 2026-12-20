import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import { HttpError } from '../errors';
import { testDb } from '../testing/firestore';
import {
  acceptsImages,
  indicativeNanoUsd,
  listModels,
  modelPrice,
  readModel,
  readPlan,
} from './catalog';

const db = testDb();

const PLAN = {
  maxTokens: 512,
  contextTokens: 8000,
  allowanceNanoUsd: 10_000_000,
  models: { claude: 'm-claude', gpt: 'm-gpt', gemini: 'm-gemini' },
};

function model(overrides: Record<string, unknown> = {}) {
  return {
    openrouterId: 'meta-llama/llama-3.1-8b-instruct',
    name: 'Llama 3.1 8B',
    tier: 'basic',
    contextTokens: 128_000,
    promptNanoUsdPerMTokens: 20_000_000,
    completionNanoUsdPerMTokens: 50_000_000,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readPlan', () => {
  it('lê plans/{planId}; rótulo, preço e acúmulo ausentes vêm da definição do código (#91)', async () => {
    await db.doc('plans/free').set(PLAN);
    expect(await readPlan(db, 'free')).toEqual({
      ...PLAN,
      label: 'Free',
      priceBrlCents: 0,
      annualPriceBrlCents: 0,
      accumulation: null,
    });
    await db.doc('plans/plus').set(PLAN);
    expect(await readPlan(db, 'plus')).toMatchObject({
      label: 'Plus',
      priceBrlCents: 3000,
      annualPriceBrlCents: 30_000,
      accumulation: { validityMonths: 3, capMultiplier: 2 },
    });
  });

  it('o documento pode sobrescrever rótulo, preço e acúmulo (#91)', async () => {
    await db.doc('plans/pro').set({
      ...PLAN,
      label: 'Pro anual',
      priceBrlCents: 7000,
      annualPriceBrlCents: 77_000,
      accumulation: { validityMonths: 2, capMultiplier: 3 },
    });
    expect(await readPlan(db, 'pro')).toMatchObject({
      label: 'Pro anual',
      priceBrlCents: 7000,
      annualPriceBrlCents: 77_000,
      accumulation: { validityMonths: 2, capMultiplier: 3 },
    });
  });

  it('lê os preços cadastrados na Stripe por intervalo, quando o documento os traz (#10)', async () => {
    await db.doc('plans/plus').set({
      ...PLAN,
      stripePriceIds: { month: 'price_plus_month', year: 'price_plus_year' },
    });
    expect((await readPlan(db, 'plus')).stripePriceIds).toEqual({
      month: 'price_plus_month',
      year: 'price_plus_year',
    });
    await db.doc('plans/plus').set(PLAN);
    expect(await readPlan(db, 'plus')).not.toHaveProperty('stripePriceIds');
  });

  it('acúmulo inválido no documento falha fechado (#91)', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await db
      .doc('plans/plus')
      .set({ ...PLAN, accumulation: { validityMonths: 0, capMultiplier: 2 } });
    await expect(readPlan(db, 'plus')).rejects.toMatchObject({ code: 'PLAN_UNAVAILABLE' });
  });

  it('falha fechado com 503 PLAN_UNAVAILABLE quando o plano falta ou é inválido', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await db.doc('plans/pro').delete();
    await expect(readPlan(db, 'pro')).rejects.toMatchObject({
      status: 503,
      code: 'PLAN_UNAVAILABLE',
    });
    await db.doc('plans/plus').set({ ...PLAN, maxTokens: 0 });
    const failure: unknown = await readPlan(db, 'plus').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(HttpError);
    expect(error).toHaveBeenCalledWith('catalog.plan_unavailable', { planId: 'plus' });
  });

  it('exige o mapeamento models (marca → id do modelo) com ao menos uma marca (#92)', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const withoutModels: Partial<typeof PLAN> = { ...PLAN };
    delete withoutModels.models;
    for (const invalid of [
      withoutModels,
      { ...PLAN, models: {} },
      { ...PLAN, models: { llama: 'm-llama' } },
      { ...PLAN, models: { gpt: '' } },
    ]) {
      await db.doc('plans/plus').set(invalid);
      await expect(readPlan(db, 'plus')).rejects.toMatchObject({ code: 'PLAN_UNAVAILABLE' });
    }
  });

  it('aceita plano com só parte das marcas e ignora o campo legado tiers (#92)', async () => {
    await db.doc('plans/plus').set({ ...PLAN, models: { gpt: 'm-gpt' }, tiers: ['basic'] });
    const plan = await readPlan(db, 'plus');
    expect(plan.models).toEqual({ gpt: 'm-gpt' });
    expect(plan).not.toHaveProperty('tiers');
  });
});

describe('readModel', () => {
  it('lê models/{id} com o id do documento', async () => {
    const id = `m-${randomUUID()}`;
    await db.doc(`models/${id}`).set(model());
    expect(await readModel(db, id)).toEqual({ id, ...model() });
  });

  it('falha fechado com 503 MODEL_UNAVAILABLE quando falta, é inválido ou está oculto', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const missing = `m-${randomUUID()}`;
    await expect(readModel(db, missing)).rejects.toMatchObject({
      status: 503,
      code: 'MODEL_UNAVAILABLE',
    });
    const invalid = `m-${randomUUID()}`;
    await db.doc(`models/${invalid}`).set(model({ promptNanoUsdPerMTokens: -1 }));
    await expect(readModel(db, invalid)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    const hidden = `m-${randomUUID()}`;
    await db.doc(`models/${hidden}`).set(model({ hidden: true }));
    await expect(readModel(db, hidden)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });
});

describe('listModels', () => {
  it('lista os modelos válidos e visíveis, ignorando os inválidos com aviso', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const tag = randomUUID();
    await db.doc(`models/a-${tag}`).set(model({ name: 'A' }));
    await db.doc(`models/b-${tag}`).set(model({ tier: 'nenhuma' }));
    await db.doc(`models/c-${tag}`).set(model({ hidden: true }));

    const ids = (await listModels(db)).map((m) => m.id);

    expect(ids).toContain(`a-${tag}`);
    expect(ids).not.toContain(`b-${tag}`);
    expect(ids).not.toContain(`c-${tag}`);
    expect(warn).toHaveBeenCalledWith('catalog.invalid_model', { modelId: `b-${tag}` });
  });
});

describe('indicativeNanoUsd', () => {
  it('é o custo da mensagem típica: 1.000 tokens de entrada e 500 de saída', () => {
    // 1000 × 20 nUSD + 500 × 50 nUSD por token = 45.000 nUSD.
    expect(indicativeNanoUsd({ id: 'm', ...model() } as never)).toBe(45_000);
  });
});

describe('acceptsImages', () => {
  it('lê inputModalities de models/{id} (cópia de architecture.input_modalities)', async () => {
    const id = `m-${randomUUID()}`;
    await db.doc(`models/${id}`).set(model({ inputModalities: ['text', 'image'] }));
    const entry = await readModel(db, id);
    expect(entry.inputModalities).toEqual(['text', 'image']);
    expect(acceptsImages(entry)).toBe(true);
  });

  it('falha fechado: sem inputModalities ou sem "image", o modelo é só texto', () => {
    expect(acceptsImages({ id: 'm', ...model() } as never)).toBe(false);
    expect(acceptsImages({ id: 'm', ...model({ inputModalities: ['text'] }) } as never)).toBe(
      false,
    );
  });

  it('inputModalities fora do formato invalida o modelo (503 MODEL_UNAVAILABLE)', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const id = `m-${randomUUID()}`;
    await db.doc(`models/${id}`).set(model({ inputModalities: 'image' }));
    await expect(readModel(db, id)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });
});

describe('modelPrice', () => {
  it('repassa o preço por imagem do modelo (imageNanoUsdPerImage) ao pior caso (#83)', async () => {
    const id = `m-${randomUUID()}`;
    await db.doc(`models/${id}`).set(model({ imageNanoUsdPerImage: 1_445_000 }));
    expect(modelPrice(await readModel(db, id))).toMatchObject({ imageNanoUsdPerImage: 1_445_000 });
    expect(modelPrice({ id: 'm', ...model() } as never)).not.toHaveProperty('imageNanoUsdPerImage');
  });

  it('preço por imagem negativo invalida o modelo', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const id = `m-${randomUUID()}`;
    await db.doc(`models/${id}`).set(model({ imageNanoUsdPerImage: -1 }));
    await expect(readModel(db, id)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });
});
