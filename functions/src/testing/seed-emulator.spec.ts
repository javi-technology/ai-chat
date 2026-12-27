import { PLAN_DEFINITIONS } from '@ai-chat/shared';
import { MICROPOINTS_PER_POINT, nanoUsdToMicropoints } from '../billing/conversion';
import { acceptsImages, listModels, readModel, readPlan } from '../catalog/catalog';
import { IMAGE_MODEL_ID, readImageModel } from '../chat/image-model';
import { readSafetyConfig } from '../safety/config';
import { testDb } from './firestore';
import { seedEmulator } from './seed-emulator';

const db = testDb();

/** Roda o seed com a coleção `models` vazia e devolve os ids criados nela. */
async function seedEmulatorOnFreshModels(): Promise<string[]> {
  await db.recursiveDelete(db.collection('models'));
  await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });
  return (await db.collection('models').listDocuments()).map((doc) => doc.id);
}

describe('seedEmulator', () => {
  it('recusa rodar fora do emulador do Firestore', async () => {
    const set = vi.fn();
    const fakeDb = { doc: () => ({ set }) } as unknown as typeof db;

    await expect(seedEmulator(fakeDb, {})).rejects.toThrow('emulador');
    expect(set).not.toHaveBeenCalled();
  });

  it('cria os documentos que a operação cria em produção, em formato válido', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    for (const planId of ['free', 'plus', 'pro'] as const) {
      await expect(readPlan(db, planId)).resolves.toBeTruthy();
    }
    expect((await db.doc('config/billing').get()).get('conversionRateId')).toBe('dev');
    expect((await db.doc('conversionRates/dev').get()).get('pointsPerUsd')).toBe(2857);
    expect((await db.doc('config/legal').get()).data()).toEqual({
      termsVersion: 'dev',
      privacyVersion: 'dev',
    });
    // Preço do gpt-oss-safeguard-20b no Bedrock (spike #56) e o limite da chave dedicada.
    await expect(readSafetyConfig(db, 'req-1')).resolves.toEqual({
      promptNanoUsdPerMTokens: 70_000_000,
      completionNanoUsdPerMTokens: 200_000_000,
      providerKeyDailyLimitUsd: 10,
    });
  });

  it('planos com a franquia, o rótulo, os preços (#10) e o acúmulo da #91', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    for (const planId of ['free', 'plus', 'pro'] as const) {
      const plan = await readPlan(db, planId);
      const definition = PLAN_DEFINITIONS[planId];
      // Franquia em pontos pelo fator de desenvolvimento (2857 pontos/USD): o
      // arredondamento para cima pode passar de no máximo 1 microponto por
      // nano-USD; nunca fica abaixo da franquia definida.
      const micropoints = nanoUsdToMicropoints(plan.allowanceNanoUsd, 2857);
      expect(micropoints).toBeGreaterThanOrEqual(
        definition.allowancePoints * MICROPOINTS_PER_POINT,
      );
      expect(micropoints - definition.allowancePoints * MICROPOINTS_PER_POINT).toBeLessThan(3);
      expect(plan).toMatchObject({
        label: definition.label,
        priceBrlCents: definition.priceBrlCents,
        annualPriceBrlCents: definition.annualPriceBrlCents,
        accumulation: definition.accumulation,
      });
      expect((await db.doc(`plans/${planId}`).get()).get('label')).toBe(definition.label);
    }
  });

  it('mapeia cada plano para as três marcas com os modelos decididos na #92', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    const slugs: Record<string, Record<string, string>> = {};
    for (const planId of ['free', 'plus', 'pro'] as const) {
      const { models } = await readPlan(db, planId);
      slugs[planId] = {};
      for (const [brand, id] of Object.entries(models)) {
        slugs[planId][brand] = (await readModel(db, id)).openrouterId;
      }
    }
    expect(slugs).toEqual({
      free: {
        claude: 'anthropic/claude-haiku-5.5',
        gpt: 'openai/gpt-4.1-nano',
        // #125: o 2.5 Flash Lite não tem endpoint ZDR; o Free usa o Gemini do Plus.
        gemini: 'google/gemini-3.1-flash-lite',
      },
      plus: {
        claude: 'anthropic/claude-haiku-5.5',
        // #146: a OpenRouter desativa o GPT-4.1 Mini em 14/01/2027.
        gpt: 'openai/gpt-6-luna',
        gemini: 'google/gemini-3.1-flash-lite',
      },
      // Decisão do Vinicius: o GPT-6.3 Astra no lugar do 6.2, com o mesmo preço.
      pro: {
        claude: 'anthropic/claude-opus-5.5',
        gpt: 'openai/gpt-6.3-astra',
        gemini: 'google/gemini-4-neon',
      },
    });
  });

  it('todos os modelos dos planos aceitam imagem, com o preço da OpenRouter em nano-USD', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    const models = await listModels(db);
    const bySlug = new Map(models.map((model) => [model.openrouterId, model]));
    // Preços conferidos em GET /api/v1/models (US$ 1/M = 1e9 nUSD por milhão).
    const expected = {
      'anthropic/claude-haiku-5.5': [100_000_000, 500_000_000, undefined],
      'anthropic/claude-opus-5.5': [4_000_000_000, 20_000_000_000, undefined],
      'openai/gpt-4.1-nano': [100_000_000, 400_000_000, undefined],
      'openai/gpt-6-luna': [100_000_000, 500_000_000, undefined],
      'openai/gpt-6.3-astra': [8_000_000_000, 40_000_000_000, undefined],
      'google/gemini-3.1-flash-lite': [250_000_000, 1_500_000_000, 250],
      'google/gemini-4-neon': [3_000_000_000, 15_000_000_000, 3000],
    };
    for (const [slug, [prompt, completion, image]] of Object.entries(expected)) {
      const model = bySlug.get(slug);
      expect(model, slug).toBeDefined();
      if (!model) continue;
      expect(acceptsImages(model), slug).toBe(true);
      expect(
        [
          model.promptNanoUsdPerMTokens,
          model.completionNanoUsdPerMTokens,
          model.imageNanoUsdPerImage,
        ],
        slug,
      ).toEqual([prompt, completion, image]);
    }
  });

  it('todos os modelos do Free e do Plus ficam na faixa básica (#146)', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    for (const planId of ['free', 'plus'] as const) {
      for (const id of Object.values((await readPlan(db, planId)).models)) {
        expect((await readModel(db, id)).tier, id).toBe('basic');
      }
    }
  });

  it('cria o modelo de geração de imagem da #126 com o preço da OpenRouter', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    // Preços conferidos em GET /api/v1/models: US$ 0,25/M de entrada, US$ 1,50/M
    // de texto de saída e US$ 30/M de token de imagem gerada.
    await expect(readImageModel(db, IMAGE_MODEL_ID)).resolves.toMatchObject({
      openrouterId: 'google/gemini-3.1-flash-lite-image',
      promptNanoUsdPerMTokens: 250_000_000,
      completionNanoUsdPerMTokens: 1_500_000_000,
      imageOutputNanoUsdPerMTokens: 30_000_000_000,
      outputModalities: ['image', 'text'],
    });
  });

  it('só cria modelos usados por algum plano (#125), mais o de imagem da #126', async () => {
    const seeded = await seedEmulatorOnFreshModels();

    const used = new Set<string>();
    for (const planId of ['free', 'plus', 'pro'] as const) {
      for (const id of Object.values((await readPlan(db, planId)).models)) used.add(id);
    }
    // O modelo de imagem serve todos os planos fora de `plans/{id}.models`.
    used.add(IMAGE_MODEL_ID);
    expect(seeded.sort()).toEqual([...used].sort());
  });

  it('usa os limites do bloco 3: max_tokens e contexto por plano', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    const limits = await Promise.all(
      (['free', 'plus', 'pro'] as const).map(async (planId) => {
        const { maxTokens, contextTokens } = await readPlan(db, planId);
        return { maxTokens, contextTokens };
      }),
    );
    expect(limits).toEqual([
      { maxTokens: 1024, contextTokens: 4000 },
      { maxTokens: 2048, contextTokens: 16_000 },
      { maxTokens: 8192, contextTokens: 64_000 },
    ]);
  });

  it('a franquia diária do Free dá 30 pontos exatos com o fator 2857', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    const { allowanceNanoUsd } = await readPlan(db, 'free');
    expect(allowanceNanoUsd).toBe(10_500_525);
    expect(nanoUsdToMicropoints(allowanceNanoUsd, 2857)).toBe(30_000_000);
  });
});
