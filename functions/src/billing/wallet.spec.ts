import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { seedConversionRate, testDb, testUid } from '../testing/firestore';
import { creditAllowance, readWallet } from './credits';
import { releaseReservation } from './reconciliation';
import { reserve } from './reservation';
import { settle } from './settlement';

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
      reserve(db, {
        planId: 'free',
        uid,
        requestId: 'req-1',
        worstCaseNanoUsd: 100,
        alternatives: [],
        now: NOW,
      }),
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

/**
 * Carteira malformada no caminho real (#91, QA da Lupa): concessão, reserva,
 * acerto e liberação (todas rodam o passe de expiração) recusam e não gravam
 * nada; carteira e ledger ficam idênticos ao estado anterior.
 */
describe('carteira fora do formato falha fechado em todas as transações (#91)', () => {
  const START = new Date('2026-12-01T15:00:00Z');
  // Depois do vencimento do pacote do dia: o passe de expiração teria baixa a dar.
  const LATER = new Date('2026-12-03T15:00:00Z');

  /** Carteira válida com um pacote do dia e uma reserva aberta (`req-1`). */
  async function walletWithReservation(): Promise<string> {
    const uid = testUid();
    await creditAllowance(db, {
      uid,
      periodId: '2026-12-01',
      allowanceNanoUsd: 10_000,
      now: START,
    });
    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 400,
      alternatives: [],
      now: START,
    });
    return uid;
  }

  type Patch = (wallet: Record<string, unknown>, lot: Record<string, unknown>) => void;
  const CASES: [string, Patch][] = [
    ['pacote daily com expiresAt null (Lupa 1)', (_w, lot) => (lot['expiresAt'] = null)],
    ['pacote com micropoints 1.5 (Lupa 2)', (_w, lot) => (lot['micropoints'] = 1.5)],
    ['pacote com writeOffs em texto (Lupa 3)', (_w, lot) => (lot['writeOffs'] = 'texto')],
    ['pacote com micropoints NaN', (_w, lot) => (lot['micropoints'] = Number.NaN)],
    ['pacote com micropoints Infinity', (_w, lot) => (lot['micropoints'] = Infinity)],
    ['pacote com writeOffs negativo', (_w, lot) => (lot['writeOffs'] = -1)],
    ['pacote com writeOffs fracionário', (_w, lot) => (lot['writeOffs'] = 0.5)],
    ['pacote com id vazio', (_w, lot) => (lot['id'] = '')],
    ['pacote com campo extra', (_w, lot) => (lot['bonus'] = 1)],
    ['franchiseMicropoints em texto', (w) => (w['franchiseMicropoints'] = '10000')],
    ['topupMicropoints fracionário', (w) => (w['topupMicropoints'] = 0.5)],
    ['heldMicropoints null', (w) => (w['heldMicropoints'] = null)],
    ['freeQuotaMicropoints em texto', (w) => (w['freeQuotaMicropoints'] = '30')],
    ['freeQuotaPeriodId numérico', (w) => (w['freeQuotaPeriodId'] = 20261201)],
  ];

  async function corrupt(uid: string, patch: Patch): Promise<void> {
    const data = (await db.doc(`wallets/${uid}`).get()).data() ?? {};
    const lots = data['franchiseLots'] as Record<string, unknown>[];
    patch(data, lots[0] ?? {});
    await db.doc(`wallets/${uid}`).set(data);
  }

  /** Estado gravado: conteúdo e `updateTime` da carteira, da reserva e do ledger. */
  async function snapshot(uid: string): Promise<unknown> {
    const stamp = (doc: { updateTime?: Timestamp }) =>
      doc.updateTime
        ? `${String(doc.updateTime.seconds)}.${String(doc.updateTime.nanoseconds)}`
        : null;
    const wallet = await db.doc(`wallets/${uid}`).get();
    const reservations = await db.collection('reservations').where('uid', '==', uid).get();
    const ledger = await db.collection(`users/${uid}/ledger`).get();
    return {
      wallet: { data: wallet.data(), at: stamp(wallet) },
      reservations: reservations.docs.map((d) => ({ id: d.id, data: d.data(), at: stamp(d) })),
      ledger: ledger.docs.map((d) => ({ id: d.id, data: d.data(), at: stamp(d) })),
    };
  }

  const OPERATIONS: [string, (uid: string) => Promise<unknown>][] = [
    [
      'creditAllowance',
      (uid) =>
        creditAllowance(db, { uid, periodId: '2026-12-03', allowanceNanoUsd: 10_000, now: LATER }),
    ],
    [
      'reserve',
      (uid) =>
        reserve(db, {
          planId: 'free',
          uid,
          requestId: 'req-2',
          worstCaseNanoUsd: 100,
          alternatives: [],
          now: LATER,
        }),
    ],
    [
      'settle',
      (uid) =>
        settle(db, {
          uid,
          requestId: 'req-1',
          costNanoUsd: 300,
          model: 'meta-llama/llama-3.1-8b-instruct',
          tokensIn: 20,
          tokensOut: 4,
          finishReason: 'stop',
          deliveredText: true,
          now: LATER,
        }),
    ],
    [
      'releaseReservation',
      (uid) => releaseReservation(db, { uid, requestId: 'req-1', now: LATER }),
    ],
  ];

  describe.each(CASES)('%s', (_name, patch) => {
    it.each(OPERATIONS)('%s recusa, registra o erro sem uid e não grava nada', async (_op, run) => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const uid = await walletWithReservation();
      await corrupt(uid, patch);
      const before = await snapshot(uid);

      await expect(run(uid)).rejects.toThrow('Carteira fora do formato.');

      expect(await snapshot(uid)).toEqual(before);
      expect(error).toHaveBeenCalledWith('billing.wallet_invalid_lots', expect.any(Object));
      expect(JSON.stringify(error.mock.calls)).not.toContain(uid);
    });

    it('a leitura do saldo (readWallet) também recusa', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const uid = await walletWithReservation();
      await corrupt(uid, patch);

      await expect(readWallet(db, uid)).rejects.toThrow();
    });
  });

  it('pacote mensal com expiresAt null (Lupa 1, caso relatado) também recusa na concessão', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const uid = testUid();
    await db.doc(`wallets/${uid}`).set({
      franchiseMicropoints: 1_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
      franchiseLots: [{ ...VALID_LOT, expiresAt: null }],
    });
    const before = await snapshot(uid);

    await expect(
      creditAllowance(db, {
        uid,
        periodId: '2027-01',
        allowanceNanoUsd: 10_000,
        accumulation: { validityMonths: 3, capMultiplier: 2 },
        now: LATER,
      }),
    ).rejects.toThrow();

    expect(await snapshot(uid)).toEqual(before);
  });
});
