import type { Timestamp } from 'firebase-admin/firestore';
import { testDb, seedConversionRate, testUid } from '../testing/firestore';
import { creditAllowance, creditTopUp, readWallet } from './credits';
import { HttpError } from '../errors';
import { markPendingCost, releaseReservation } from './reconciliation';
import { reserve } from './reservation';
import { settle } from './settlement';

const db = testDb();
const NOW = new Date('2026-12-02T12:00:00Z');

// Fator 1000 pontos/USD: 1 nUSD = 1 microponto, para as contas ficarem legíveis.
beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

async function walletWith(micropoints: number): Promise<string> {
  const uid = testUid();
  await creditTopUp(db, { uid, eventId: 'initial-balance', micropoints });
  return uid;
}

describe('reserve', () => {
  it('bloqueia o pior caso convertido e cria a reserva aberta', async () => {
    const uid = await walletWith(1_000);

    const reservation = await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    });

    expect(reservation).toMatchObject({ heldMicropoints: 600, status: 'open' });
    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 1_000,
      heldMicropoints: 600,
    });
    const doc = await db.doc(`reservations/${uid}_req-1`).get();
    expect(doc.data()).toMatchObject({
      uid,
      requestId: 'req-1',
      heldMicropoints: 600,
      worstCaseNanoUsd: 600,
      conversionRateId: 'rate-1000',
      pointsPerUsd: 1000,
      status: 'open',
      generationId: null,
      attempts: 0,
    });
    // expiresAt = timeout da api (900 s) + margem
    expect((doc.get('expiresAt') as Timestamp).toMillis()).toBeGreaterThan(NOW.getTime() + 900_000);
  });

  it('não gera lançamento no ledger: reserva é bloqueio, não consumo', async () => {
    const uid = await walletWith(1_000);

    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    });

    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id)).toEqual(['initial-balance_top_up']);
  });

  it.each([
    [
      'open',
      'REQUEST_IN_PROGRESS',
      'Esta mensagem ainda está sendo processada. Aguarde a resposta.',
    ],
    [
      'pending_cost',
      'REQUEST_ALREADY_PROCESSED',
      'Esta mensagem já foi processada. Envie de novo para tentar outra vez.',
    ],
    [
      'settled',
      'REQUEST_ALREADY_PROCESSED',
      'Esta mensagem já foi processada. Envie de novo para tentar outra vez.',
    ],
    [
      'released',
      'REQUEST_ALREADY_PROCESSED',
      'Esta mensagem já foi processada. Envie de novo para tentar outra vez.',
    ],
  ] as const)(
    'recusa o reenvio do mesmo requestId com reserva %s (409 %s), sem bloquear saldo',
    async (status, code, message) => {
      const uid = await walletWith(1_000);
      const input = {
        uid,
        planId: 'free' as const,
        requestId: 'req-1',
        worstCaseNanoUsd: 600,
        alternatives: [],
        now: NOW,
      };
      await reserve(db, input);
      if (status === 'pending_cost') {
        await markPendingCost(db, {
          uid,
          requestId: 'req-1',
          generationId: 'gen-1',
          deliveredText: true,
        });
      } else if (status === 'settled') {
        await settle(db, {
          uid,
          requestId: 'req-1',
          costNanoUsd: 450,
          model: 'google/gemini-2.5-flash-lite',
          tokensIn: 18,
          tokensOut: 70,
          finishReason: 'stop',
          deliveredText: true,
        });
      } else if (status === 'released') {
        await releaseReservation(db, { uid, requestId: 'req-1' });
      }
      const before = await readWallet(db, uid);

      const error: unknown = await reserve(db, input).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({ status: 409, code, message });
      expect(await readWallet(db, uid)).toEqual(before);
      const doc = await db.doc(`reservations/${uid}_req-1`).get();
      expect(doc.get('status')).toBe(status);
    },
  );

  it.each([
    ['dentro do prazo', -1, 'REQUEST_IN_PROGRESS'],
    ['com expiresAt vencido', 0, 'REQUEST_ALREADY_PROCESSED'],
  ] as const)(
    'recusa o reenvio com a reserva open %s (409 %s), sem bloquear saldo',
    async (_label, offsetFromExpirationMs, code) => {
      const uid = await walletWith(1_000);
      const input = {
        uid,
        planId: 'free' as const,
        requestId: 'req-1',
        worstCaseNanoUsd: 600,
        alternatives: [],
        now: NOW,
      };
      const reservation = await reserve(db, input);
      const before = await readWallet(db, uid);
      const now = new Date(reservation.expiresAt.toMillis() + offsetFromExpirationMs);

      const error: unknown = await reserve(db, { ...input, now }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({ status: 409, code });
      expect(await readWallet(db, uid)).toEqual(before);
      const doc = await db.doc(`reservations/${uid}_req-1`).get();
      expect(doc.get('status')).toBe('open');
    },
  );

  it('recusa com 402 INSUFFICIENT_BALANCE e alternativas que cabem, sem bloquear nada', async () => {
    const uid = await walletWith(1_000);

    await expect(
      reserve(db, {
        planId: 'free',
        uid,
        requestId: 'req-1',
        worstCaseNanoUsd: 1_001,
        alternatives: [
          { modelId: 'standard', worstCaseNanoUsd: 900 },
          { modelId: 'premium', worstCaseNanoUsd: 50_000 },
          { modelId: 'basic', worstCaseNanoUsd: 100 },
        ],
        now: NOW,
      }),
    ).rejects.toMatchObject({
      status: 402,
      code: 'INSUFFICIENT_BALANCE',
      details: { alternativeModels: ['basic', 'standard'], topupAvailable: false },
    });
    expect((await readWallet(db, uid)).heldMicropoints).toBe(0);
    expect((await db.doc(`reservations/${uid}_req-1`).get()).exists).toBe(false);
  });

  it('com a recarga disponível (#10), o 402 avisa', async () => {
    const uid = await walletWith(1_000);

    await expect(
      reserve(db, {
        planId: 'free',
        uid,
        requestId: 'req-topup',
        worstCaseNanoUsd: 1_001,
        alternatives: [],
        topupAvailable: true,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 402, details: { topupAvailable: true } });
  });

  it('calcula as alternativas só quando o saldo não cobre (função preguiçosa)', async () => {
    const uid = await walletWith(1_000);
    const alternatives = vi.fn(() =>
      Promise.resolve([
        { modelId: 'standard', worstCaseNanoUsd: 900 },
        { modelId: 'premium', worstCaseNanoUsd: 50_000 },
      ]),
    );

    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'ok',
      worstCaseNanoUsd: 100,
      alternatives,
      now: NOW,
    });
    expect(alternatives).not.toHaveBeenCalled();

    await expect(
      reserve(db, {
        planId: 'free',
        uid,
        requestId: 'caro',
        worstCaseNanoUsd: 5_000,
        alternatives,
        now: NOW,
      }),
    ).rejects.toMatchObject({
      status: 402,
      details: { alternativeModels: ['standard'], topupAvailable: false },
    });
    expect(alternatives).toHaveBeenCalledTimes(1);
  });

  it('desconta o que já está reservado do saldo livre', async () => {
    const uid = await walletWith(1_000);
    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    });

    await expect(
      reserve(db, {
        planId: 'free',
        uid,
        requestId: 'req-2',
        worstCaseNanoUsd: 401,
        alternatives: [],
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' });
  });

  it('duas reservas simultâneas não estouram o saldo', async () => {
    const uid = await walletWith(1_000);

    const results = await Promise.allSettled(
      ['req-a', 'req-b'].map((requestId) =>
        reserve(db, {
          planId: 'free',
          uid,
          requestId,
          worstCaseNanoUsd: 600,
          alternatives: [],
          now: NOW,
        }),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    for (const r of rejected) {
      expect(r.reason).toMatchObject({ code: 'INSUFFICIENT_BALANCE' });
    }
    expect((await readWallet(db, uid)).heldMicropoints).toBe(600);
  }, 60_000);

  it('recusa a 3ª resposta simultânea com 429 TOO_MANY_STREAMS, sem bloquear nada', async () => {
    const uid = await walletWith(10_000);
    const input = {
      uid,
      planId: 'free' as const,
      worstCaseNanoUsd: 100,
      alternatives: [],
      now: NOW,
    };
    await reserve(db, { ...input, requestId: 'req-a' });
    await reserve(db, { ...input, requestId: 'req-b' });

    const failure: unknown = await reserve(db, { ...input, requestId: 'req-c' }).catch(
      (e: unknown) => e,
    );

    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ status: 429, code: 'TOO_MANY_STREAMS' });
    expect((await readWallet(db, uid)).heldMicropoints).toBe(200);
    expect((await db.doc(`reservations/${uid}_req-c`).get()).exists).toBe(false);
  });

  it('não conta reservas vencidas nem as que já saíram de open', async () => {
    const uid = await walletWith(10_000);
    const input = { uid, planId: 'free' as const, worstCaseNanoUsd: 100, alternatives: [] };
    await reserve(db, { ...input, requestId: 'old', now: new Date('2026-12-01T00:00:00Z') });
    await reserve(db, { ...input, requestId: 'pending', now: NOW });
    await markPendingCost(db, {
      uid,
      requestId: 'pending',
      generationId: 'g',
      deliveredText: true,
    });
    await reserve(db, { ...input, requestId: 'req-a', now: NOW });

    await expect(reserve(db, { ...input, requestId: 'req-b', now: NOW })).resolves.toMatchObject({
      status: 'open',
    });
  });
});

describe('pacotes de franquia vencidos na reserva e na liberação (#91)', () => {
  const ACCUMULATES = { validityMonths: 3, capMultiplier: 2 };
  const DEC = new Date('2026-12-05T15:00:00Z');
  const JAN = new Date('2027-01-05T15:00:00Z');
  const AFTER_DEC_EXPIRY = new Date('2027-03-06T15:00:00Z');

  async function grant(uid: string, periodId: string, now: Date) {
    await creditAllowance(db, {
      uid,
      periodId,
      allowanceNanoUsd: 1_000,
      accumulation: ACCUMULATES,
      now,
    });
  }

  it('pacote vencido não conta como saldo livre, mesmo sem passe anterior', async () => {
    const uid = testUid();
    await grant(uid, '2026-12', DEC);

    await expect(
      reserve(db, {
        planId: 'free',
        uid,
        requestId: 'req-1',
        worstCaseNanoUsd: 600,
        alternatives: [],
        now: AFTER_DEC_EXPIRY,
      }),
    ).rejects.toMatchObject({ status: 402, code: 'INSUFFICIENT_BALANCE' });
  });

  it('a reserva dá baixa no pacote vencido e bloqueia sobre os vigentes', async () => {
    const uid = testUid();
    await grant(uid, '2026-12', DEC);
    await grant(uid, '2027-01', JAN);

    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: AFTER_DEC_EXPIRY,
    });

    const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-1_expiration`).get();
    expect(writeOff.get('amountMicropoints')).toBe(-1_000);
    expect(await readWallet(db, uid)).toMatchObject({
      franchiseMicropoints: 1_000,
      heldMicropoints: 600,
    });
  });

  it('a liberação depois do vencimento dá baixa no que estava retido', async () => {
    const uid = testUid();
    await grant(uid, '2026-12', DEC);
    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: new Date('2027-03-05T14:00:00Z'),
    });

    await releaseReservation(db, { uid, requestId: 'req-1', now: AFTER_DEC_EXPIRY });

    expect(await readWallet(db, uid)).toMatchObject({
      franchiseMicropoints: 0,
      heldMicropoints: 0,
    });
    const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-1_expiration`).get();
    expect(writeOff.get('amountMicropoints')).toBe(-1_000);
  });
});
