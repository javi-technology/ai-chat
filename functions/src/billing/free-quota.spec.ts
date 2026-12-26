import { randomUUID } from 'node:crypto';
import {
  contendedTransactionTimeoutMs,
  ledgerSum,
  seedConversionRate,
  testUid,
} from '../testing/firestore';
import { creditAllowance, readWallet } from './credits';
import {
  freeQuotaCreditMicropoints,
  grantFreeQuota,
  shouldGrantFreeQuota,
  type FreeQuotaInput,
} from './free-quota';
import { reserve } from './reservation';
import { settle } from './settlement';
import { testDb } from '../testing/firestore';

const db = testDb();
const DAY = '2026-12-03';
// Fator 1000: 1 nUSD = 1 microponto. Cota de 30 pontos = 30.000.000 nUSD.
const QUOTA = 30_000_000;
// Transações simultâneas na mesma carteira: no emulador, cada rodada de
// disputa espera 2 s pelo lock e o SDK repete com backoff (issue #61).
const CONTENDED_TIMEOUT_MS = contendedTransactionTimeoutMs();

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
  it('assinante sem saldo pago recebe a cota do dia no saldo separado, como free_quota', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 100 });

    await grantFreeQuota(db, input(uid));

    const entry = await db.doc(`users/${uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(entry.data()).toMatchObject({
      type: 'allowance',
      source: 'free_quota',
      requestId: `allowance-free-${DAY}`,
      amountMicropoints: QUOTA,
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      freeQuotaMicropoints: QUOTA,
    });
    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 100,
      topupMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaMicropoints: QUOTA,
      freeQuotaPeriodId: DAY,
    });
  });

  it('não concede a quem ainda tem saldo pago que cobre a mensagem', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 5_000 });

    await grantFreeQuota(db, input(uid));

    expect((await db.collection(`users/${uid}/ledger`).get()).empty).toBe(true);
    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 5_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });

  it('o saldo reservado não conta como pago livre', async () => {
    const uid = testUid();
    await setWallet(uid, { franchiseMicropoints: 5_000, heldMicropoints: 4_900 });

    await grantFreeQuota(db, input(uid));

    expect((await readWallet(db, uid)).freeQuotaMicropoints).toBe(QUOTA);
  });

  it(
    'é idempotente: envios simultâneos creditam uma vez só',
    async () => {
      const uid = testUid();
      await setWallet(uid, {});

      await Promise.all([
        grantFreeQuota(db, input(uid)),
        grantFreeQuota(db, input(uid)),
        grantFreeQuota(db, input(uid)),
      ]);

      expect(await ledgerSum(db, uid)).toBe(QUOTA);
      expect((await readWallet(db, uid)).freeQuotaMicropoints).toBe(QUOTA);
    },
    CONTENDED_TIMEOUT_MS,
  );

  it('respeita o dia: gasta a cota e não ganha outra no mesmo dia; no dia seguinte completa', async () => {
    const uid = testUid();
    await setWallet(uid, {});
    await grantFreeQuota(db, input(uid));
    // Gasta quase toda a cota (sobram 10 micropontos), com o ledger acompanhando.
    await setWallet(uid, { freeQuotaMicropoints: 10, freeQuotaPeriodId: DAY });

    await grantFreeQuota(db, input(uid));
    expect((await readWallet(db, uid)).freeQuotaMicropoints).toBe(10);

    const next = '2026-12-04';
    await grantFreeQuota(db, input(uid, { periodId: next }));
    const entry = await db.doc(`users/${uid}/ledger/allowance-free-${next}_allowance`).get();
    expect(entry.get('freeQuotaMicropoints')).toBe(QUOTA - 10);
    expect(await readWallet(db, uid)).toMatchObject({
      freeQuotaMicropoints: QUOTA,
      freeQuotaPeriodId: next,
    });
  });

  it('cota integral de ontem: hoje marca o dia sem crédito novo', async () => {
    const uid = testUid();
    await setWallet(uid, { freeQuotaMicropoints: QUOTA, freeQuotaPeriodId: '2026-12-02' });

    await grantFreeQuota(db, input(uid));

    expect(await readWallet(db, uid)).toMatchObject({
      freeQuotaMicropoints: QUOTA,
      freeQuotaPeriodId: DAY,
    });
    const entry = await db.doc(`users/${uid}/ledger/allowance-free-${DAY}_allowance`).get();
    expect(entry.get('amountMicropoints')).toBe(0);
  });

  it('sem modelo do Free no catálogo, não concede', async () => {
    const uid = testUid();
    await setWallet(uid, {});

    await grantFreeQuota(db, input(uid, { cheapestFreeWorstCaseNanoUsd: null }));

    expect(await ledgerSum(db, uid)).toBe(0);
  });
});

describe('cota do Free na reserva, no acerto e na renovação', () => {
  const FREE_ALTERNATIVES = [{ modelId: 'free-barato', worstCaseNanoUsd: 300 }];
  const NOW = new Date('2026-12-03T15:00:00Z');

  it('modelo fora do Free nunca usa a cota, com ou sem marca: 402 com as alternativas do Free', async () => {
    const uid = testUid();
    // Sem marca alguma: a restrição vem da origem do saldo.
    await setWallet(uid, { freeQuotaMicropoints: QUOTA });

    for (const freeQuota of [{ modelAllowed: false, alternatives: FREE_ALTERNATIVES }, undefined]) {
      await expect(
        reserve(db, {
          planId: 'free',
          uid,
          requestId: randomUUID(),
          worstCaseNanoUsd: 1_000,
          alternatives: [{ modelId: 'plus-caro', worstCaseNanoUsd: 1_000 }],
          ...(freeQuota ? { freeQuota } : {}),
          now: NOW,
        }),
      ).rejects.toMatchObject({
        status: 402,
        code: 'INSUFFICIENT_BALANCE',
        details: { alternativeModels: freeQuota ? ['free-barato'] : [], topupAvailable: false },
      });
    }
    expect((await readWallet(db, uid)).heldMicropoints).toBe(0);
  });

  it('modelo do Free reserva da cota e o acerto debita a cota, com o ledger batendo', async () => {
    const uid = testUid();
    await setWallet(uid, {});
    await grantFreeQuota(db, input(uid));

    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'req-free',
      worstCaseNanoUsd: 300,
      alternatives: [],
      freeQuota: { modelAllowed: true, alternatives: FREE_ALTERNATIVES },
      now: NOW,
    });
    expect((await readWallet(db, uid)).heldMicropoints).toBe(300);

    await settle(db, {
      uid,
      requestId: 'req-free',
      costNanoUsd: 120,
      model: 'served/model',
      tokensIn: 10,
      tokensOut: 5,
      finishReason: 'stop',
      deliveredText: true,
    });

    const wallet = await readWallet(db, uid);
    expect(wallet).toMatchObject({
      franchiseMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaMicropoints: QUOTA - 120,
    });
    const usage = await db.doc(`users/${uid}/ledger/req-free_usage`).get();
    expect(usage.data()).toMatchObject({ franchiseMicropoints: 0, freeQuotaMicropoints: -120 });
    expect(await ledgerSum(db, uid)).toBe(
      wallet.franchiseMicropoints + wallet.topupMicropoints + (wallet.freeQuotaMicropoints ?? 0),
    );
  });

  it('a renovação mensal completa a franquia cheia, tira a marca e não mexe na cota', async () => {
    const uid = testUid();
    await setWallet(uid, { freeQuotaMicropoints: 7_000_000, freeQuotaPeriodId: DAY });

    await creditAllowance(db, {
      uid,
      periodId: '2027-01',
      allowanceNanoUsd: 500_000_000,
      accumulation: { validityMonths: 3, capMultiplier: 2 },
    });

    const wallet = await readWallet(db, uid);
    expect(wallet).toMatchObject({
      franchiseMicropoints: 500_000_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaMicropoints: 7_000_000,
    });
    expect(wallet.freeQuotaPeriodId).toBeUndefined();
    const entry = await db.doc(`users/${uid}/ledger/allowance-2027-01_allowance`).get();
    expect(entry.get('source')).toBe('plan');
  });
});
