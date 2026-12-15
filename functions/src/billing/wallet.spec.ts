import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { seedConversionRate, testDb, testUid } from '../testing/firestore';
import { readWallet } from './credits';
import { reserve } from './reservation';

const db = testDb();
const NOW = new Date('2026-12-14T15:00:00Z');

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const VALID_LOT = {
  id: '2026-12',
  kind: 'monthly',
  micropoints: 1_000,
  expiresAt: Timestamp.fromDate(new Date('2027-03-14T15:00:00Z')),
  writeOffs: 0,
};

describe('readWalletInTransaction com pacotes malformados (#91)', () => {
  it('franchiseLots que não é array: registra o erro e falha fechado, sem gravar', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const uid = testUid();
    await db.doc(`wallets/${uid}`).set({
      franchiseMicropoints: 1_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
      franchiseLots: 'quebrado',
    });

    await expect(readWallet(db, uid)).rejects.toThrow();
    await expect(
      reserve(db, { uid, requestId: 'req-1', worstCaseNanoUsd: 100, alternatives: [], now: NOW }),
    ).rejects.toThrow();

    expect(error).toHaveBeenCalledWith('billing.wallet_invalid_lots', { reason: 'not_array' });
    expect(JSON.stringify(error.mock.calls)).not.toContain(uid);
    expect((await db.doc(`wallets/${uid}`).get()).get('heldMicropoints')).toBe(0);
    expect((await db.doc(`reservations/${uid}_req-1`).get()).exists).toBe(false);
  });

  it('item de franchiseLots rejeitado: registra o índice e falha fechado, sem truncar o saldo', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const uid = testUid();
    await db.doc(`wallets/${uid}`).set({
      franchiseMicropoints: 1_500,
      topupMicropoints: 0,
      heldMicropoints: 0,
      franchiseLots: [VALID_LOT, { ...VALID_LOT, id: '2027-01', kind: 'anual', micropoints: 500 }],
    });

    await expect(readWallet(db, uid)).rejects.toThrow();

    expect(error).toHaveBeenCalledWith('billing.wallet_invalid_lots', {
      reason: 'invalid_lot',
      index: 1,
    });
    expect((await db.doc(`wallets/${uid}`).get()).get('franchiseLots')).toHaveLength(2);
  });

  it('pacotes válidos seguem sendo lidos', async () => {
    const uid = testUid();
    await db.doc(`wallets/${uid}`).set({
      franchiseMicropoints: 1_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
      franchiseLots: [VALID_LOT],
    });

    expect((await readWallet(db, uid)).franchiseLots).toHaveLength(1);
  });
});
