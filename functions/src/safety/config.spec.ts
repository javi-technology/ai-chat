import { logger } from 'firebase-functions';
import { HttpError } from '../errors';
import { testDb } from '../testing/firestore';
import { GLOBAL_DAILY_CAP_NANO_USD } from './budget';
import { classificationWorstCaseNanoUsd, globalDailyCapNanoUsd, readSafetyConfig } from './config';

const db = testDb();

const VALID_SAFETY_CONFIG = {
  promptNanoUsdPerMTokens: 70_000_000,
  completionNanoUsdPerMTokens: 200_000_000,
  providerKeyDailyLimitUsd: 10,
};

afterEach(async () => {
  vi.restoreAllMocks();
  await db.doc('config/safety').delete();
});

describe('globalDailyCapNanoUsd', () => {
  it('usa o limite da chave dedicada quando ele é menor que o teto do código', () => {
    expect(globalDailyCapNanoUsd({ ...VALID_SAFETY_CONFIG, providerKeyDailyLimitUsd: 2.5 })).toBe(
      2_500_000_000,
    );
  });

  it('nunca passa do teto do código', () => {
    expect(globalDailyCapNanoUsd(VALID_SAFETY_CONFIG)).toBe(GLOBAL_DAILY_CAP_NANO_USD);
  });
});

describe('readSafetyConfig', () => {
  it('lê o preço do classificador e o limite registrado da chave dedicada', async () => {
    await db.doc('config/safety').set(VALID_SAFETY_CONFIG);
    expect(await readSafetyConfig(db, 'req-1')).toEqual(VALID_SAFETY_CONFIG);
  });

  it.each([
    [
      'sem preço',
      { providerKeyDailyLimitUsd: 10 },
      ['promptNanoUsdPerMTokens', 'completionNanoUsdPerMTokens'],
    ],
    [
      'sem o limite da chave',
      { promptNanoUsdPerMTokens: 1, completionNanoUsdPerMTokens: 1 },
      ['providerKeyDailyLimitUsd'],
    ],
    [
      'limite da chave acima do teto global',
      { ...VALID_SAFETY_CONFIG, providerKeyDailyLimitUsd: 11 },
      ['providerKeyDailyLimitUsd'],
    ],
    [
      'preço negativo',
      { ...VALID_SAFETY_CONFIG, promptNanoUsdPerMTokens: -1 },
      ['promptNanoUsdPerMTokens'],
    ],
  ])('%s: 503 SAFETY_UNAVAILABLE e log só com os campos', async (_name, data, fields) => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await db.doc('config/safety').set(data);

    const caught = await readSafetyConfig(db, 'req-1').catch((e: unknown) => e);

    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).code).toBe('SAFETY_UNAVAILABLE');
    expect(error.mock.calls).toEqual([['safety.config_invalid', { requestId: 'req-1', fields }]]);
  });

  it('ausente: 503 SAFETY_UNAVAILABLE e log próprio (#104)', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const caught = await readSafetyConfig(db, 'req-1').catch((e: unknown) => e);

    expect(caught).toMatchObject({ status: 503, code: 'SAFETY_UNAVAILABLE' });
    expect(error.mock.calls).toEqual([['safety.config_missing', { requestId: 'req-1' }]]);
  });
});

describe('classificationWorstCaseNanoUsd', () => {
  it('payload real mais o teto de saída, arredondado para cima', () => {
    // 32.000 × 0,07 + 1.024 × 0,20 µUSD = 2.240 + 204,8 → 2.444.800 nUSD.
    expect(classificationWorstCaseNanoUsd(VALID_SAFETY_CONFIG, 32_000, 1024)).toBe(2_444_800);
    expect(
      classificationWorstCaseNanoUsd(
        { ...VALID_SAFETY_CONFIG, promptNanoUsdPerMTokens: 1, completionNanoUsdPerMTokens: 0 },
        1,
        0,
      ),
    ).toBe(1);
  });
});
