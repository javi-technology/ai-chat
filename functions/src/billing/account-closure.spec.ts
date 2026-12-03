import { HttpError } from '../errors';
import { testDb, seedConversionRate, testUid } from '../testing/firestore';
import { closeWalletInTransaction } from './account-closure';
import { creditTopUp } from './credits';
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
  await reserve(db, { uid, requestId, worstCaseNanoUsd: 600, alternatives: [], now: NOW });
}

function closeWallet(uid: string): Promise<void> {
  return db.runTransaction((tx) => closeWalletInTransaction(tx, db, uid));
}

async function walletExists(uid: string): Promise<boolean> {
  return (await db.doc(`wallets/${uid}`).get()).exists;
}

describe('closeWalletInTransaction', () => {
  it('apaga a carteira e mantém o ledger quando não há reserva em aberto', async () => {
    const uid = await userWithWallet();

    await closeWallet(uid);

    expect(await walletExists(uid)).toBe(false);
    expect((await db.collection(`users/${uid}/ledger`).get()).size).toBe(1);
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
});
