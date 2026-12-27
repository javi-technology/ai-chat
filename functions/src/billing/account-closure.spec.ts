import { HttpError } from '../errors';
import { ledgerSum, testDb, seedConversionRate, testUid } from '../testing/firestore';
import { closeWalletInTransaction } from './account-closure';
import { creditAllowance, creditTopUp } from './credits';
import { markPendingCost, releaseReservation } from './reconciliation';
import { reserve } from './reservation';

const db = testDb();
const NOW = new Date('2026-12-03T12:00:00Z');

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

async function userWithWallet(): Promise<string> {
  const uid = testUid();
  await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 1_000 });
  return uid;
}

async function openReservation(uid: string, requestId = 'req-1'): Promise<void> {
  await reserve(db, {
    planId: 'free',
    uid,
    requestId,
    worstCaseNanoUsd: 600,
    alternatives: [],
    now: NOW,
  });
}

function closeWallet(uid: string, closureId = 'fechamento-1'): Promise<void> {
  return db.runTransaction((tx) => closeWalletInTransaction(tx, db, uid, closureId));
}

async function walletExists(uid: string): Promise<boolean> {
  return (await db.doc(`wallets/${uid}`).get()).exists;
}

describe('closeWalletInTransaction', () => {
  it('apaga a carteira e mantém o ledger quando não há reserva em aberto', async () => {
    const uid = await userWithWallet();

    await closeWallet(uid);

    expect(await walletExists(uid)).toBe(false);
    expect((await db.collection(`users/${uid}/ledger`).get()).size).toBe(2);
  });

  it('não bloqueia por reserva já liberada', async () => {
    const uid = await userWithWallet();
    await openReservation(uid);
    await releaseReservation(db, { uid, requestId: 'req-1' });

    await closeWallet(uid);

    expect(await walletExists(uid)).toBe(false);
  });

  it('recusa com 409 ACCOUNT_DELETION_BLOCKED quando há reserva open', async () => {
    const uid = await userWithWallet();
    await openReservation(uid);

    const error = await closeWallet(uid).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 409, code: 'ACCOUNT_DELETION_BLOCKED' });
    expect(await walletExists(uid)).toBe(true);
  });

  it('recusa quando há reserva pending_cost aguardando a reconciliação', async () => {
    const uid = await userWithWallet();
    await openReservation(uid);
    await markPendingCost(db, {
      uid,
      requestId: 'req-1',
      generationId: 'gen-1',
      deliveredText: true,
    });

    await expect(closeWallet(uid)).rejects.toMatchObject({ code: 'ACCOUNT_DELETION_BLOCKED' });
    expect(await walletExists(uid)).toBe(true);
  });

  it('não bloqueia por reserva aberta de outro usuário', async () => {
    const other = await userWithWallet();
    await openReservation(other);
    const uid = await userWithWallet();

    await closeWallet(uid);

    expect(await walletExists(uid)).toBe(false);
    expect(await walletExists(other)).toBe(true);
  });

  it('funciona para quem nunca teve carteira', async () => {
    await expect(closeWallet(testUid())).resolves.toBeUndefined();
  });

  it('lança account_closure zerando franquia e recarga, e o ledger volta a bater com a carteira', async () => {
    const uid = await userWithWallet();
    await creditAllowance(db, { uid, periodId: '2026-12-03', allowanceNanoUsd: 500 });

    await closeWallet(uid, 'fechamento-1');

    const closure = await db.doc(`users/${uid}/ledger/fechamento-1_account_closure`).get();
    expect(closure.data()).toMatchObject({
      uid,
      type: 'account_closure',
      requestId: 'fechamento-1',
      amountMicropoints: -1_500,
      franchiseMicropoints: -500,
      topupMicropoints: -1_000,
      costNanoUsd: null,
      conversionRateId: null,
      pointsPerUsd: null,
    });
    expect(await ledgerSum(db, uid)).toBe(0);
  });

  it('não lança account_closure quando não há saldo a zerar', async () => {
    const uid = testUid();

    await closeWallet(uid);

    expect((await db.collection(`users/${uid}/ledger`).get()).size).toBe(0);
  });

  it('não devolve a franquia a quem se recadastra no mesmo período, só no seguinte', async () => {
    const uid = testUid();
    await creditAllowance(db, { uid, periodId: '2026-12-03', allowanceNanoUsd: 500 });
    await closeWallet(uid);

    await creditAllowance(db, { uid, periodId: '2026-12-03', allowanceNanoUsd: 500 });
    expect((await db.doc(`wallets/${uid}`).get()).get('franchiseMicropoints') ?? 0).toBe(0);

    await creditAllowance(db, { uid, periodId: '2026-12-04', allowanceNanoUsd: 500 });
    expect((await db.doc(`wallets/${uid}`).get()).get('franchiseMicropoints')).toBe(500);
    expect(await ledgerSum(db, uid)).toBe(500);
  });
});
