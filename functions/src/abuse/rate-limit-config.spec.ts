import { logger } from 'firebase-functions';
import { testDb, testUid } from '../testing/firestore';
import {
  DEFAULT_RATE_LIMITS,
  readPlanAssignment,
  readPlanId,
  readRateLimits,
  type RateLimits,
} from './rate-limit-config';

const db = testDb();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DEFAULT_RATE_LIMITS', () => {
  it('traz os valores da opção B do bloco 6 como padrão configurável', () => {
    expect(DEFAULT_RATE_LIMITS).toEqual({
      messages: {
        free: { perMinute: 10, perHour: 100 },
        plus: { perMinute: 20, perHour: null },
        pro: { perMinute: 30, perHour: null },
      },
      messagesPerIpPerMinute: 120,
      profileCreationPerIp: { perHour: 5, perDay: 20 },
      authEmail: { perEmailPerHour: 3, perIpPerHour: 10 },
    });
  });
});

describe('readRateLimits', () => {
  it('usa config/rateLimits quando válido', async () => {
    const custom = {
      ...DEFAULT_RATE_LIMITS,
      messagesPerIpPerMinute: 300,
    };
    await db.doc('config/rateLimits').set(custom);

    expect(await readRateLimits(db)).toEqual(custom);
  });

  it('completa com o padrão os limites de e-mail ausentes numa configuração antiga', async () => {
    const old: Partial<RateLimits> = { ...DEFAULT_RATE_LIMITS, messagesPerIpPerMinute: 300 };
    delete old.authEmail;
    await db.doc('config/rateLimits').set(old);

    expect(await readRateLimits(db)).toEqual({
      ...old,
      authEmail: DEFAULT_RATE_LIMITS.authEmail,
    });
  });

  it('cai no padrão do código, com aviso no log, sem a configuração', async () => {
    await db.doc('config/rateLimits').delete();
    const warn = vi.spyOn(logger, 'warn');

    expect(await readRateLimits(db)).toEqual(DEFAULT_RATE_LIMITS);
    expect(warn).toHaveBeenCalledWith('rate_limit.config_default', { reason: 'missing' });
  });

  it('cai no padrão quando a configuração tem formato inesperado', async () => {
    await db.doc('config/rateLimits').set({ messagesPerIpPerMinute: 'muito' });
    const warn = vi.spyOn(logger, 'warn');

    expect(await readRateLimits(db)).toEqual(DEFAULT_RATE_LIMITS);
    expect(warn).toHaveBeenCalledWith('rate_limit.config_default', { reason: 'invalid' });
  });
});

describe('readPlanId', () => {
  it('lê o plano de users/{uid}', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'pro' });

    expect(await readPlanId(db, uid)).toBe('pro');
  });

  it('é free quando o perfil não tem plano (até o gateway, #10)', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });

    expect(await readPlanId(db, uid)).toBe('free');
  });

  it('é free, com aviso, para plano desconhecido', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'diamante' });
    const warn = vi.spyOn(logger, 'warn');

    expect(await readPlanId(db, uid)).toBe('free');
    expect(warn).toHaveBeenCalledWith('rate_limit.unknown_plan', { uid });
  });
});

describe('readPlanAssignment (#10)', () => {
  it('lê o plano e a origem (stripe, manual ou free)', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'plus', planSource: 'stripe' });
    expect(await readPlanAssignment(db, uid)).toEqual({ planId: 'plus', source: 'stripe' });
  });

  it('plano pago sem origem gravada (anterior ao gateway) conta como concessão manual', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'pro' });
    expect(await readPlanAssignment(db, uid)).toEqual({ planId: 'pro', source: 'manual' });
  });

  it('Free sem origem gravada é free', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });
    expect(await readPlanAssignment(db, uid)).toEqual({ planId: 'free', source: 'free' });
  });
});
