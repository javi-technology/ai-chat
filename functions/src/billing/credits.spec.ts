import { testDb, seedConversionRate, ledgerSum, testUid } from '../testing/firestore';
import { HttpError } from '../errors';
import { creditAllowance, creditTopUp, readWallet } from './credits';

const db = testDb();
const RATE = 2857;

beforeEach(async () => {
  await seedConversionRate(db, 'test-rate', RATE);
});

describe('readWallet', () => {
  it('devolve saldo zerado para quem ainda não tem lançamentos', async () => {
    expect(await readWallet(db, testUid())).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });
});

describe('creditAllowance', () => {
  it('cria o lançamento franquia convertido pelo fator vigente e credita a carteira', async () => {
    const uid = testUid();

    // US$ 0,01 × 2857 pontos/USD = 28,57 pontos
    await creditAllowance(db, { uid, periodId: '2026-12-02', allowanceNanoUsd: 10_000_000 });

    const entry = await db.doc(`users/${uid}/ledger/allowance-2026-12-02_allowance`).get();
    expect(entry.data()).toMatchObject({
      uid,
      type: 'allowance',
      requestId: 'allowance-2026-12-02',
      amountMicropoints: 28_570_000,
      franchiseMicropoints: 28_570_000,
      topupMicropoints: 0,
      costNanoUsd: null,
      conversionRateId: 'test-rate',
      pointsPerUsd: RATE,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    expect(entry.get('createdAt')).toBeDefined();
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('é idempotente por período: repetir não credita de novo', async () => {
    const uid = testUid();
    const input = { uid, periodId: '2026-12-02', allowanceNanoUsd: 10_000_000 };

    await creditAllowance(db, input);
    await creditAllowance(db, input);

    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
    expect(await ledgerSum(db, uid)).toBe(28_570_000);
  });

  it('completa só o que falta da franquia do período anterior (não acumula)', async () => {
    const uid = testUid();
    await creditAllowance(db, { uid, periodId: '2026-12-01', allowanceNanoUsd: 10_000_000 });
    await db.doc(`wallets/${uid}`).update({ franchiseMicropoints: 7_000_000 });

    await creditAllowance(db, { uid, periodId: '2026-12-02', allowanceNanoUsd: 10_000_000 });

    const entry = await db.doc(`users/${uid}/ledger/allowance-2026-12-02_allowance`).get();
    expect(entry.get('amountMicropoints')).toBe(21_570_000);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('perdoa o saldo de franquia negativo ao completar a franquia cheia', async () => {
    const uid = testUid();
    await creditAllowance(db, { uid, periodId: '2026-12-01', allowanceNanoUsd: 10_000_000 });
    await db.doc(`wallets/${uid}`).update({ franchiseMicropoints: -1_000 });

    await creditAllowance(db, { uid, periodId: '2026-12-02', allowanceNanoUsd: 10_000_000 });

    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('falha fechado (503) quando não há fator vigente configurado', async () => {
    await db.doc('config/billing').delete();

    await expect(
      creditAllowance(db, { uid: testUid(), periodId: '2026-12-02', allowanceNanoUsd: 1 }),
    ).rejects.toMatchObject({ status: 503, code: 'CONVERSION_RATE_UNAVAILABLE' });
    await expect(
      creditAllowance(db, { uid: testUid(), periodId: '2026-12-02', allowanceNanoUsd: 1 }),
    ).rejects.toBeInstanceOf(HttpError);
  });
});

describe('creditTopUp', () => {
  it('credita a recarga no saldo de recarga, idempotente pelo id do evento', async () => {
    const uid = testUid();

    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 5_000_000 });
    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 5_000_000 });

    const entry = await db.doc(`users/${uid}/ledger/evt-1_top_up`).get();
    expect(entry.data()).toMatchObject({
      type: 'top_up',
      amountMicropoints: 5_000_000,
      franchiseMicropoints: 0,
      topupMicropoints: 5_000_000,
      conversionRateId: 'test-rate',
    });
    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 5_000_000,
      heldMicropoints: 0,
    });
  });
});
