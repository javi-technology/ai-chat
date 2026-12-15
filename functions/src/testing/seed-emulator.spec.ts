import { PLAN_DEFINITIONS } from '@ai-chat/shared';
import { MICROPOINTS_PER_POINT, nanoUsdToMicropoints } from '../billing/conversion';
import { acceptsImages, listModels, readModel, readPlan } from '../catalog/catalog';
import { readDescriptionModel } from '../chat/image-description';
import { readSafetyConfig } from '../safety/config';
import { clearImageDescription } from './image-description';
import { testDb } from './firestore';
import { seedEmulator } from './seed-emulator';

const db = testDb();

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
    const ids = (await listModels(db)).map((model) => model.id);
    expect(ids).toEqual(expect.arrayContaining(['dev-llama-3-1-8b', 'dev-gpt-4o-mini']));
    expect((await db.doc('config/billing').get()).get('conversionRateId')).toBe('dev');
    expect((await db.doc('conversionRates/dev').get()).get('pointsPerUsd')).toBe(2857);
    expect((await db.doc('config/legal').get()).data()).toEqual({
      termsVersion: 'dev',
      privacyVersion: 'dev',
    });
    // Preço do gpt-oss-safeguard-20b no Bedrock (spike #56) e o limite da chave dedicada.
    await expect(readSafetyConfig(db)).resolves.toEqual({
      promptNanoUsdPerMTokens: 70_000_000,
      completionNanoUsdPerMTokens: 200_000_000,
      providerKeyDailyLimitUsd: 10,
    });
  });

  it('planos com a franquia, o rótulo, o preço e o acúmulo da #91', async () => {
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
        accumulation: definition.accumulation,
      });
      expect((await db.doc(`plans/${planId}`).get()).get('label')).toBe(definition.label);
    }
  });

  it('tem um modelo sem visão e modelos com visão para testar imagem (#83)', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    expect(acceptsImages(await readModel(db, 'dev-llama-3-1-8b'))).toBe(false);
    expect(acceptsImages(await readModel(db, 'dev-gpt-4o-mini'))).toBe(true);
    expect(acceptsImages(await readModel(db, 'dev-gemini-2-5-flash'))).toBe(true);
  });

  it('configura a conversão de imagem com o Gemini 2.5 Flash-Lite (#85)', async () => {
    await seedEmulator(db, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });

    try {
      const model = await readDescriptionModel(db);
      expect(model).toMatchObject({
        id: 'dev-gemini-2-5-flash-lite',
        openrouterId: 'google/gemini-2.5-flash-lite',
      });
      expect(acceptsImages(model)).toBe(true);
    } finally {
      // Os outros testes dividem o emulador e escolhem a própria conversão.
      await clearImageDescription(db);
    }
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
