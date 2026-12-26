import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpError } from '../errors';
import { testDb, testUid } from '../testing/firestore';
import {
  GLOBAL_DAILY_CAP_NANO_USD,
  USER_DAILY_CAP_NANO_USD,
  reserveSafetyBudget,
  settleSafetyBudget,
} from './budget';

const db = testDb();

/** Cada teste usa um dia próprio, para não dividir o teto global com outro. */
function isolatedDay(): { now: Date; key: string } {
  const offset = Math.floor(Math.random() * 100_000);
  const midday = Date.UTC(2030, 0, 1, 15) + offset * 86_400_000;
  const now = new Date(midday);
  return { now, key: now.toISOString().slice(0, 10) };
}

async function used(path: string): Promise<number | undefined> {
  return (await db.doc(path).get()).get('usedNanoUsd') as number | undefined;
}

function input(uid: string, now: Date, worstCaseNanoUsd: number, overrides = {}) {
  return {
    uid,
    planId: 'free' as const,
    requestId: randomUUID(),
    stage: 'input' as const,
    worstCaseNanoUsd,
    globalCapNanoUsd: GLOBAL_DAILY_CAP_NANO_USD,
    now,
    ...overrides,
  };
}

async function errorOf(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('Esperava um HttpError.');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('tetos decididos pelo dono', () => {
  it('US$ 10/dia global e US$ 0,05 / 0,20 / 0,50 por usuário (Free / Plus / Pro)', () => {
    expect(GLOBAL_DAILY_CAP_NANO_USD).toBe(10_000_000_000);
    expect(USER_DAILY_CAP_NANO_USD).toEqual({
      free: 50_000_000,
      plus: 200_000_000,
      pro: 500_000_000,
    });
  });
});

describe('reserveSafetyBudget e settleSafetyBudget', () => {
  it('reserva o pior caso no usuário e no global e acerta pelo custo real', async () => {
    const uid = testUid();
    const { now, key } = isolatedDay();
    const call = input(uid, now, 3_000_000);

    await reserveSafetyBudget(db, call);
    expect(await used(`safetyBudget/user_${uid}_${key}`)).toBe(3_000_000);
    expect(await used(`safetyBudget/global_${key}`)).toBe(3_000_000);

    await settleSafetyBudget(db, { ...call, costNanoUsd: 1_200_000 });
    expect(await used(`safetyBudget/user_${uid}_${key}`)).toBe(1_200_000);
    expect(await used(`safetyBudget/global_${key}`)).toBe(1_200_000);
    const record = await db.doc(`safetyCalls/${uid}_${call.requestId}_input`).get();
    expect(record.data()).toMatchObject({
      status: 'settled',
      costNanoUsd: 1_200_000,
      costKnown: true,
      day: key,
    });
  });

  it.each(['free', 'plus', 'pro'] as const)(
    'guarda o plano %s do momento da chamada, mantido no acerto (#130)',
    async (planId) => {
      const uid = testUid();
      const { now } = isolatedDay();
      const call = input(uid, now, 3_000_000, { planId });
      const record = db.doc(`safetyCalls/${uid}_${call.requestId}_input`);

      await reserveSafetyBudget(db, call);
      expect((await record.get()).get('planId')).toBe(planId);

      await settleSafetyBudget(db, { ...call, costNanoUsd: 1_200_000 });
      expect((await record.get()).data()).toMatchObject({ status: 'settled', planId });
    },
  );

  it('registro anterior ao plano é acertado sem ganhar plano suposto (#130)', async () => {
    const uid = testUid();
    const { now } = isolatedDay();
    const call = input(uid, now, 3_000_000);
    const record = db.doc(`safetyCalls/${uid}_${call.requestId}_input`);
    await reserveSafetyBudget(db, call);
    await record.update({ planId: FieldValue.delete() });

    await settleSafetyBudget(db, { ...call, costNanoUsd: 1_200_000 });

    expect((await record.get()).data()).toMatchObject({ status: 'settled' });
    expect((await record.get()).data()).not.toHaveProperty('planId');
  });

  it('custo desconhecido mantém o pior caso, nunca zero', async () => {
    const uid = testUid();
    const { now, key } = isolatedDay();
    const call = input(uid, now, 3_000_000);
    await reserveSafetyBudget(db, call);

    await settleSafetyBudget(db, { ...call, costNanoUsd: null });

    expect(await used(`safetyBudget/global_${key}`)).toBe(3_000_000);
    const record = await db.doc(`safetyCalls/${uid}_${call.requestId}_input`).get();
    expect(record.data()).toMatchObject({ status: 'settled', costKnown: false });
  });

  it('acerto repetido não ajusta duas vezes', async () => {
    const uid = testUid();
    const { now, key } = isolatedDay();
    const call = input(uid, now, 3_000_000);
    await reserveSafetyBudget(db, call);
    await settleSafetyBudget(db, { ...call, costNanoUsd: 1_000_000 });
    await settleSafetyBudget(db, { ...call, costNanoUsd: 1_000_000 });
    expect(await used(`safetyBudget/global_${key}`)).toBe(1_000_000);
  });

  it('o mesmo requestId e etapa não reserva de novo (409)', async () => {
    const uid = testUid();
    const { now, key } = isolatedDay();
    const call = input(uid, now, 1_000_000);
    await reserveSafetyBudget(db, call);

    const error = await errorOf(reserveSafetyBudget(db, call));

    expect(error.code).toBe('REQUEST_ALREADY_PROCESSED');
    expect(await used(`safetyBudget/global_${key}`)).toBe(1_000_000);
  });

  it.each([
    ['free', 50_000_000],
    ['plus', 200_000_000],
    ['pro', 500_000_000],
  ] as const)(
    'teto do %s: passou, 429 SAFETY_DAILY_LIMIT até a meia-noite de Brasília',
    async (planId, cap) => {
      const uid = testUid();
      const { now, key } = isolatedDay();
      await reserveSafetyBudget(db, input(uid, now, cap - 1000, { planId }));

      const error = await errorOf(reserveSafetyBudget(db, input(uid, now, 1001, { planId })));

      expect(error.status).toBe(429);
      expect(error.code).toBe('SAFETY_DAILY_LIMIT');
      // 15:00 UTC = 12:00 em Brasília: faltam 12 h.
      expect(error.details).toEqual({ retryAfterSeconds: 12 * 3600 });
      expect(await used(`safetyBudget/user_${uid}_${key}`)).toBe(cap - 1000);
      // Cabe exatamente no teto.
      await reserveSafetyBudget(db, input(uid, now, 1000, { planId }));
    },
  );

  it('o teto do usuário vira no dia seguinte de Brasília', async () => {
    const uid = testUid();
    const { now } = isolatedDay();
    await reserveSafetyBudget(db, input(uid, now, 50_000_000));
    const nextDay = new Date(now.getTime() + 86_400_000);
    await expect(reserveSafetyBudget(db, input(uid, nextDay, 50_000_000))).resolves.toBeUndefined();
  });

  it('teto global esgotado: 503 SAFETY_UNAVAILABLE com log, sem reservar', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { now, key } = isolatedDay();
    await db.doc(`safetyBudget/global_${key}`).set({ usedNanoUsd: GLOBAL_DAILY_CAP_NANO_USD - 10 });

    const caught = await errorOf(reserveSafetyBudget(db, input(testUid(), now, 11)));

    expect(caught.status).toBe(503);
    expect(caught.code).toBe('SAFETY_UNAVAILABLE');
    expect(error).toHaveBeenCalledWith('safety.global_budget_exhausted', { day: key });
    expect(await used(`safetyBudget/global_${key}`)).toBe(GLOBAL_DAILY_CAP_NANO_USD - 10);
  });

  it('reservas simultâneas não passam do teto do usuário', async () => {
    const uid = testUid();
    const { now, key } = isolatedDay();

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => reserveSafetyBudget(db, input(uid, now, 20_000_000))),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(await used(`safetyBudget/user_${uid}_${key}`)).toBe(40_000_000);
  }, 30_000);

  it('reservas simultâneas não passam do teto global', async () => {
    const { now, key } = isolatedDay();
    await db.doc(`safetyBudget/global_${key}`).set({
      usedNanoUsd: GLOBAL_DAILY_CAP_NANO_USD - 30_000_000,
      alerted50: true,
      alerted80: true,
    });
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => reserveSafetyBudget(db, input(testUid(), now, 10_000_000))),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(await used(`safetyBudget/global_${key}`)).toBe(GLOBAL_DAILY_CAP_NANO_USD);
  }, 30_000);

  it('teto global menor (limite da chave): recusa e alerta sobre ele', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { now, key } = isolatedDay();
    const cap = { globalCapNanoUsd: 100_000_000, planId: 'pro' as const };

    await reserveSafetyBudget(db, input(testUid(), now, 50_000_000, cap));
    expect(warn).toHaveBeenCalledWith('safety.global_budget_alert', {
      day: key,
      thresholdPercent: 50,
    });
    const error = await errorOf(reserveSafetyBudget(db, input(testUid(), now, 60_000_000, cap)));
    expect(error.status).toBe(503);
    expect(await used(`safetyBudget/global_${key}`)).toBe(50_000_000);
  });

  it('alerta uma vez ao cruzar 50% e 80% do teto global, sem conteúdo', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { now, key } = isolatedDay();
    await db
      .doc(`safetyBudget/global_${key}`)
      .set({ usedNanoUsd: GLOBAL_DAILY_CAP_NANO_USD / 2 - 1_000_000 });

    await reserveSafetyBudget(db, input(testUid(), now, 2_000_000));
    await reserveSafetyBudget(db, input(testUid(), now, 2_000_000));
    expect(warn.mock.calls.filter(([event]) => event === 'safety.global_budget_alert')).toEqual([
      ['safety.global_budget_alert', { day: key, thresholdPercent: 50 }],
    ]);

    await db
      .doc(`safetyBudget/global_${key}`)
      .update({ usedNanoUsd: GLOBAL_DAILY_CAP_NANO_USD * 0.8 - 1_000_000 });
    await reserveSafetyBudget(db, input(testUid(), now, 2_000_000));
    await reserveSafetyBudget(db, input(testUid(), now, 2_000_000));
    expect(warn.mock.calls.filter(([event]) => event === 'safety.global_budget_alert')).toEqual([
      ['safety.global_budget_alert', { day: key, thresholdPercent: 50 }],
      ['safety.global_budget_alert', { day: key, thresholdPercent: 80 }],
    ]);
  });
});
