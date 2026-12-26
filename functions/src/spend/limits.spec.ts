import { logger } from 'firebase-functions';
import { HttpError } from '../errors';
import { testDb } from '../testing/firestore';
import { clearSpend, seedSpend, spendOf } from '../testing/spend';
import {
  DEFAULT_SPEND_LIMITS,
  readServicePause,
  readSpendLimits,
  requireServiceOpen,
} from './limits';

const db = testDb();
// 15h em Brasília; dia só deste arquivo.
const NOW = new Date('2031-03-10T18:00:00Z');
const DAY = '2031-03-10';
const NEXT_DAY = '2031-03-11';
const RESETS_AT = '2031-03-11T03:00:00.000Z';
const USD = 1_000_000_000;

beforeEach(async () => {
  await Promise.all([clearSpend(db, DAY), clearSpend(db, NEXT_DAY)]);
  await db.doc('config/spendLimits').delete();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.doc('config/spendLimits').delete();
});

function pauseFor(planId: 'free' | 'plus' | 'pro', now = NOW) {
  return readServicePause(db, { planId, now });
}

describe('readSpendLimits', () => {
  it('sem config/spendLimits, valem US$ 10, US$ 30 e avisos em 50, 80 e 100%', async () => {
    expect(await readSpendLimits(db)).toEqual({
      level1Usd: 10,
      level2Usd: 30,
      alertPercents: [50, 80, 100],
    });
  });

  it('config/spendLimits substitui os valores sem deploy', async () => {
    await db.doc('config/spendLimits').set({ level1Usd: 2.5, level2Usd: 5, alertPercents: [90] });
    expect(await readSpendLimits(db)).toEqual({
      level1Usd: 2.5,
      level2Usd: 5,
      alertPercents: [90],
    });
  });

  it('alertPercents ausente usa o padrão', async () => {
    await db.doc('config/spendLimits').set({ level1Usd: 1, level2Usd: 2 });
    expect((await readSpendLimits(db)).alertPercents).toEqual([50, 80, 100]);
  });

  it.each([
    ['nível 1 acima do 2', { level1Usd: 31, level2Usd: 30 }],
    ['valor negativo', { level1Usd: -1, level2Usd: 30 }],
    ['valor em texto', { level1Usd: '10', level2Usd: 30 }],
    ['campo faltando', { level1Usd: 10 }],
  ])('%s: usa o padrão, nunca sem limite, com aviso', async (_name, config) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await db.doc('config/spendLimits').set(config);
    expect(await readSpendLimits(db)).toEqual(DEFAULT_SPEND_LIMITS);
    expect(warn).toHaveBeenCalledWith('spend.config_default', { reason: 'invalid' });
  });
});

describe('readServicePause', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  it('sem gasto no dia, nada para', async () => {
    expect(await pauseFor('free')).toBeNull();
    expect(await pauseFor('pro')).toBeNull();
  });

  it('um nano-USD abaixo do nível 1, nada para', async () => {
    await seedSpend(db, NOW, 10 * USD - 1);
    expect(await pauseFor('free')).toBeNull();
    expect(await pauseFor('plus')).toBeNull();
  });

  it('no nível 1, só o Free para; os pagos seguem até o nível 2', async () => {
    await seedSpend(db, NOW, 10 * USD);
    expect(await pauseFor('free')).toEqual({ scope: 'free', resumesAt: RESETS_AT });
    expect(await pauseFor('plus')).toBeNull();
    await seedSpend(db, NOW, 20 * USD - 1);
    expect(await pauseFor('plus')).toBeNull();
    expect(await pauseFor('pro')).toBeNull();
  });

  it('no nível 2, todos param', async () => {
    await seedSpend(db, NOW, 30 * USD);
    for (const planId of ['free', 'plus', 'pro'] as const) {
      expect(await pauseFor(planId)).toEqual({ scope: 'all', resumesAt: RESETS_AT });
    }
  });

  it('soma as partes do contador', async () => {
    for (let i = 0; i < 20; i++) await seedSpend(db, NOW, USD / 2);
    expect(await spendOf(db, DAY)).toBe(10 * USD);
    expect(await pauseFor('free')).toMatchObject({ scope: 'free' });
  });

  it('somas simultâneas não se perdem', async () => {
    await Promise.all(Array.from({ length: 10 }, () => seedSpend(db, NOW, USD)));
    expect(await spendOf(db, DAY)).toBe(10 * USD);
  }, 15_000);

  it('volta à meia-noite de Brasília, não à UTC', async () => {
    await seedSpend(db, NOW, 30 * USD);
    expect(await pauseFor('pro', new Date('2031-03-11T02:59:59Z'))).toMatchObject({ scope: 'all' });
    expect(await pauseFor('pro', new Date('2031-03-11T03:00:00Z'))).toBeNull();
  });

  it('subir o limite na configuração libera na hora', async () => {
    await seedSpend(db, NOW, 10 * USD);
    await db.doc('config/spendLimits').set({ level1Usd: 20, level2Usd: 40 });
    expect(await pauseFor('free')).toBeNull();
  });
});

describe('avisos de gasto', () => {
  function spies() {
    return {
      warn: vi.spyOn(logger, 'warn').mockImplementation(() => undefined),
      error: vi.spyOn(logger, 'error').mockImplementation(() => undefined),
    };
  }
  const alertsOf = (spy: ReturnType<typeof spies>['warn']) =>
    spy.mock.calls
      .filter(([event]) => event === 'spend.limit_alert')
      .map(([, fields]) => fields as unknown);

  it('avisa em 50 e 80% (warn) e em 100% (error), uma vez por dia', async () => {
    const { warn, error } = spies();
    await seedSpend(db, NOW, 5 * USD);
    await pauseFor('pro');
    await pauseFor('pro');
    expect(alertsOf(warn)).toEqual([{ day: DAY, level: 1, thresholdPercent: 50 }]);

    await seedSpend(db, NOW, 3 * USD);
    await pauseFor('pro');
    expect(alertsOf(warn)).toHaveLength(2);
    expect(alertsOf(warn)[1]).toEqual({ day: DAY, level: 1, thresholdPercent: 80 });
    expect(alertsOf(error)).toEqual([]);

    await seedSpend(db, NOW, 2 * USD);
    await pauseFor('pro');
    await pauseFor('free');
    expect(alertsOf(error)).toEqual([{ day: DAY, level: 1, thresholdPercent: 100 }]);
  });

  it('o nível 2 tem os próprios avisos', async () => {
    const { warn, error } = spies();
    await seedSpend(db, NOW, 30 * USD);
    await pauseFor('pro');
    expect(alertsOf(warn)).toEqual([
      { day: DAY, level: 1, thresholdPercent: 50 },
      { day: DAY, level: 1, thresholdPercent: 80 },
      { day: DAY, level: 2, thresholdPercent: 50 },
      { day: DAY, level: 2, thresholdPercent: 80 },
    ]);
    expect(alertsOf(error)).toEqual([
      { day: DAY, level: 1, thresholdPercent: 100 },
      { day: DAY, level: 2, thresholdPercent: 100 },
    ]);
  });

  it('leituras simultâneas avisam uma vez só', async () => {
    const { warn } = spies();
    await seedSpend(db, NOW, 5 * USD);
    await Promise.all([pauseFor('pro'), pauseFor('pro'), pauseFor('pro')]);
    expect(alertsOf(warn)).toHaveLength(1);
  }, 15_000);
});

describe('requireServiceOpen', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  const attempt = (planId: 'free' | 'pro') =>
    requireServiceOpen(db, { planId, now: NOW }).then(
      () => null,
      (error: unknown) => error,
    );

  it('no nível 1, recusa o Free e deixa o plano pago passar', async () => {
    await seedSpend(db, NOW, 10 * USD);
    expect(await attempt('pro')).toBeNull();
    const error = await attempt('free');
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 429,
      code: 'SERVICE_PAUSED',
      details: { scope: 'free', resumesAt: RESETS_AT, retryAfterSeconds: 9 * 3600 },
    });
  });

  it('a mensagem diz quando volta e não fala de dinheiro', async () => {
    await seedSpend(db, NOW, 30 * USD);
    const { message } = (await attempt('pro')) as HttpError;
    expect(message).toContain('volta a funcionar à meia-noite (horário de Brasília)');
    expect(message).not.toMatch(/US\$|gasto|OpenRouter|saldo/i);
  });
});
