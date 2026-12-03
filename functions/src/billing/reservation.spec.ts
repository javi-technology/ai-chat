import type { Timestamp } from 'firebase-admin/firestore';
import { testDb, seedConversionRate, testUid } from '../testing/firestore';
import { creditTopUp, readWallet } from './credits';
import { reserve } from './reservation';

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
    // expiresAt = timeout da chatApi (900 s) + margem
    expect((doc.get('expiresAt') as Timestamp).toMillis()).toBeGreaterThan(NOW.getTime() + 900_000);
  });

  it('não gera lançamento no ledger: reserva é bloqueio, não consumo', async () => {
    const uid = await walletWith(1_000);

    await reserve(db, {
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    });

    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id)).toEqual(['initial-balance_top_up']);
  });

  it('é idempotente por requestId: o reenvio devolve a reserva existente', async () => {
    const uid = await walletWith(1_000);
    const input = {
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    };

    await reserve(db, input);
    const second = await reserve(db, input);

    expect(second.heldMicropoints).toBe(600);
    expect((await readWallet(db, uid)).heldMicropoints).toBe(600);
  });

  it('recusa com 402 INSUFFICIENT_BALANCE e alternativas que cabem, sem bloquear nada', async () => {
    const uid = await walletWith(1_000);

    await expect(
      reserve(db, {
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

  it('desconta o que já está reservado do saldo livre', async () => {
    const uid = await walletWith(1_000);
    await reserve(db, {
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    });

    await expect(
      reserve(db, {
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
        reserve(db, { uid, requestId, worstCaseNanoUsd: 600, alternatives: [], now: NOW }),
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
});
