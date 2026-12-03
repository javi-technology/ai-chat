import { listModels, readPlan } from '../catalog/catalog';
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
  });
});
