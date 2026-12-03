import { ledgerSum, seedConversionRate, testUid } from '../testing/firestore';
import { creditAllowance, readWallet } from './credits';
import {
  freeQuotaCreditMicropoints,
  grantFreeQuota,
  shouldGrantFreeQuota,
  type FreeQuotaInput,
} from './free-quota';
import { reserve } from './reservation';
import { testDb } from '../testing/firestore';

const db = testDb();
const DAY = '2026-12-03';
// Fator 1000: 1 nUSD = 1 microponto. Cota de 30 pontos = 30.000.000 nUSD.
const QUOTA = 30_000_000;

function input(uid: string, overrides: Partial<FreeQuotaInput> = {}): FreeQuotaInput {
  return {
    uid,
    periodId: DAY,
    allowanceNanoUsd: QUOTA,
    cheapestFreeWorstCaseNanoUsd: 300,
    ...overrides,
  };
}

async function setWallet(uid: string, wallet: Record<string, unknown>): Promise<void> {
  await db.doc(`wallets/${uid}`).set({
    franchiseMicropoints: 0,
    topupMicropoints: 0,
    heldMicropoints: 0,
    ...wallet,
  });
}

beforeEach(async () => {
  await seedConversionRate(db, 'quota-rate', 1000);
});

describe('gatilho e valor da cota do Free (bloco 2)', () => {
  it('concede quando o saldo livre do plano não cobre o pior caso do Free mais barato', () => {
    expect(shouldGrantFreeQuota(299, 300)).toBe(true);
    expect(shouldGrantFreeQuota(300, 300)).toBe(false);
    expect(shouldGrantFreeQuota(-50, 300)).toBe(true);
  });

  it('completa até a cota do dia, contando o que já está livre', () => {
    expect(freeQuotaCreditMicropoints(QUOTA, 100)).toBe(QUOTA - 100);
    expect(freeQuotaCreditMicropoints(QUOTA, -40)).toBe(QUOTA + 40);
    expect(freeQuotaCreditMicropoints(QUOTA, QUOTA + 1)).toBe(0);
  });
});

describe('grantFreeQuota', () => {
  it('assinante com saldo zerado recebe a cota do dia, marcada como free_quota', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 100 });

    await expect(grantFreeQuota(db, input(uid))).resolves.toBe(true);

    const entry = await db.doc(`users/${uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(entry.data()).toMatchObject({
      type: 'allowance',
      source: 'free_quota',
      requestId: `allowance-free-${DAY}`,
      amountMicropoints: QUOTA - 100,
      franchiseMicropoints: QUOTA - 100,
      topupMicropoints: 0,
    });
    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: QUOTA,
      topupMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaPeriodId: DAY,
    });
    expect(await ledgerSum(db, uid)).toBe(QUOTA - 100);
  });

  it('não concede a quem ainda tem saldo do plano que cobre a mensagem', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 5_000 });

    await expect(grantFreeQuota(db, input(uid))).resolves.toBe(false);

    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.empty).toBe(true);
    expect((await readWallet(db, uid)).freeQuotaPeriodId).toBeUndefined();
  });

  it('o saldo reservado não conta como livre', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 5_000, heldMicropoints: 4_900 });

    await expect(grantFreeQuota(db, input(uid))).resolves.toBe(true);
    const wallet = await readWallet(db, uid);
    expect(wallet.franchiseMicropoints - wallet.heldMicropoints).toBe(QUOTA);
  });

  it('é idempotente: envios simultâneos creditam uma vez só', async () => {
    const uid = testUid();
    await setWallet(uid, {});

    const results = await Promise.all([
      grantFreeQuota(db, input(uid)),
      grantFreeQuota(db, input(uid)),
      grantFreeQuota(db, input(uid)),
    ]);

    expect(results).toEqual([true, true, true]);
    expect(await ledgerSum(db, uid)).toBe(QUOTA);
    expect((await readWallet(db, uid)).franchiseMicropoints).toBe(QUOTA);
  });

  it('respeita o dia: gasta a cota e não ganha outra no mesmo dia; no dia seguinte completa de novo', async () => {
    const uid = testUid();
    await setWallet(uid, {});
    await grantFreeQuota(db, input(uid));
    // A cota do dia foi gasta (sobra 10 micropontos).
    await setWallet(uid, { franchiseMicropoints: 10, freeQuotaPeriodId: DAY });

    await expect(grantFreeQuota(db, input(uid))).resolves.toBe(true);
    expect((await readWallet(db, uid)).franchiseMicropoints).toBe(10);

    const next = '2026-12-04';
    await expect(grantFreeQuota(db, input(uid, { periodId: next }))).resolves.toBe(true);
    const entry = await db.doc(`users/${uid}/ledger/allowance-free-${next}_allowance`).get();
    expect(entry.get('amountMicropoints')).toBe(QUOTA - 10);
    expect(await readWallet(db, uid)).toMatchObject({
      franchiseMicropoints: QUOTA,
      freeQuotaPeriodId: next,
    });
  });

  it('sobra da cota de ontem não conta como saldo do plano no gatilho', async () => {
    const uid = testUid();
    // 20 pontos de ontem: cobririam a mensagem, mas são cota vencida.
    await setWallet(uid, { franchiseMicropoints: 20_000_000, freeQuotaPeriodId: '2026-12-02' });

    await expect(grantFreeQuota(db, input(uid))).resolves.toBe(true);
    expect(await readWallet(db, uid)).toMatchObject({
      franchiseMicropoints: QUOTA,
      freeQuotaPeriodId: DAY,
    });
  });

  it('sem modelo do Free no catálogo, não concede', async () => {
    const uid = testUid();
    await setWallet(uid, {});

    await expect(
      grantFreeQuota(db, input(uid, { cheapestFreeWorstCaseNanoUsd: null })),
    ).resolves.toBe(false);
    expect(await ledgerSum(db, uid)).toBe(0);
  });
});

describe('cota do Free na reserva e na renovação', () => {
  const FREE_ALTERNATIVES = [{ modelId: 'free-barato', worstCaseNanoUsd: 300 }];

  it('com a cota do dia, modelo fora do Free recebe 402 com as alternativas do Free', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: QUOTA, freeQuotaPeriodId: DAY });

    await expect(
      reserve(db, {
        uid,
        requestId: 'req-plus',
        worstCaseNanoUsd: 1_000,
        alternatives: [{ modelId: 'plus-caro', worstCaseNanoUsd: 1_000 }],
        freeQuota: { periodId: DAY, modelAllowed: false, alternatives: FREE_ALTERNATIVES },
        now: new Date('2026-12-03T15:00:00Z'),
      }),
    ).rejects.toMatchObject({
      status: 402,
      code: 'INSUFFICIENT_BALANCE',
      details: { alternativeModels: ['free-barato'], topupAvailable: false },
    });
    expect((await readWallet(db, uid)).heldMicropoints).toBe(0);
  });

  it('com a cota do dia, modelo do Free reserva da cota', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: QUOTA, freeQuotaPeriodId: DAY });

    await reserve(db, {
      uid,
      requestId: 'req-free',
      worstCaseNanoUsd: 300,
      alternatives: [],
      freeQuota: { periodId: DAY, modelAllowed: true, alternatives: FREE_ALTERNATIVES },
      now: new Date('2026-12-03T15:00:00Z'),
    });

    expect(await readWallet(db, uid)).toMatchObject({
      heldMicropoints: 300,
      freeQuotaPeriodId: DAY,
    });
  });

  it('a renovação mensal do plano completa a franquia cheia e tira a marca', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 7_000_000, freeQuotaPeriodId: DAY });

    await creditAllowance(db, { uid, periodId: '2027-01', allowanceNanoUsd: 500_000_000 });

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 500_000_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
    const entry = await db.doc(`users/${uid}/ledger/allowance-2027-01_allowance`).get();
    expect(entry.get('source')).toBe('plan');
  });
});
