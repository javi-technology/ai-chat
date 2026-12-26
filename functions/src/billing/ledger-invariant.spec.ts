import { randomUUID } from 'node:crypto';
import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';
import { closeWalletInTransaction } from './account-closure';
import { creditAllowance, creditTopUp, readWallet } from './credits';
import { grantFreeQuota } from './free-quota';
import { reserve } from './reservation';
import { settle } from './settlement';

const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');

interface Totals {
  total: number;
  franchise: number;
  topup: number;
  freeQuota: number;
}

/** Soma do ledger no total e por origem. */
async function ledgerTotals(uid: string): Promise<Totals> {
  const entries = await db.collection(`users/${uid}/ledger`).get();
  const totals: Totals = { total: 0, franchise: 0, topup: 0, freeQuota: 0 };
  for (const entry of entries.docs) {
    totals.total += entry.get('amountMicropoints') as number;
    totals.franchise += entry.get('franchiseMicropoints') as number;
    totals.topup += entry.get('topupMicropoints') as number;
    totals.freeQuota += (entry.get('freeQuotaMicropoints') as number | undefined) ?? 0;
  }
  return totals;
}

/** Saldos da carteira por origem; carteira apagada vale zero (ledger vazio de saldo). */
async function walletTotals(uid: string): Promise<Totals> {
  const wallet = await readWallet(db, uid);
  const freeQuota = wallet.freeQuotaMicropoints ?? 0;
  return {
    total: wallet.franchiseMicropoints + wallet.topupMicropoints + freeQuota,
    franchise: wallet.franchiseMicropoints,
    topup: wallet.topupMicropoints,
    freeQuota,
  };
}

async function expectInvariant(uid: string): Promise<void> {
  const ledger = await ledgerTotals(uid);
  expect(ledger).toEqual(await walletTotals(uid));
  // Cada lançamento fecha: valor = soma das partes por origem.
  expect(ledger.total).toBe(ledger.franchise + ledger.topup + ledger.freeQuota);
  expect(await ledgerSum(db, uid)).toBe(ledger.total);
}

/** Reserva e acerta uma mensagem pelos fluxos reais. */
async function message(
  uid: string,
  {
    worstCase,
    cost,
    freeModel,
    emptyResponse = false,
  }: { worstCase: number; cost: number; freeModel: boolean; emptyResponse?: boolean },
): Promise<void> {
  const requestId = randomUUID();
  await reserve(db, {
    planId: 'free',
    uid,
    requestId,
    worstCaseNanoUsd: worstCase,
    alternatives: [],
    freeQuota: { modelAllowed: freeModel, alternatives: [] },
    now: NOW,
  });
  await settle(db, {
    uid,
    requestId,
    costNanoUsd: cost,
    model: 'served/model',
    tokensIn: 10,
    tokensOut: 5,
    finishReason: emptyResponse ? 'length' : 'stop',
    deliveredText: !emptyResponse,
  });
}

/**
 * Assinante que gasta o plano, recebe a cota do Free, usa a cota (com um
 * refund de resposta vazia) e compra recarga; o ledger confere a cada passo.
 * Fator 1000: 1 nUSD = 1 microponto.
 */
async function subscriberOnFreeQuota(): Promise<string> {
  const uid = testUid();
  await creditAllowance(db, { uid, periodId: '2026-12', allowanceNanoUsd: 1_000 });
  await expectInvariant(uid);

  await message(uid, { worstCase: 900, cost: 950, freeModel: false });
  await expectInvariant(uid);

  await grantFreeQuota(db, {
    uid,
    periodId: '2026-12-03',
    allowanceNanoUsd: 30_000,
    cheapestFreeWorstCaseNanoUsd: 300,
  });
  expect((await readWallet(db, uid)).freeQuotaMicropoints).toBe(30_000);
  await expectInvariant(uid);

  await message(uid, { worstCase: 300, cost: 200, freeModel: true });
  await message(uid, { worstCase: 300, cost: 250, freeModel: true, emptyResponse: true });
  await expectInvariant(uid);

  await creditTopUp(db, { uid, eventId: `topup-${randomUUID()}`, micropoints: 500 });
  await message(uid, { worstCase: 400, cost: 420, freeModel: false });
  await expectInvariant(uid);

  const wallet = await readWallet(db, uid);
  // Estado com as três origens em uso e a cota diferente de zero.
  expect(wallet.freeQuotaMicropoints).toBe(30_000 - 200);
  expect(wallet.heldMicropoints).toBe(0);
  return uid;
}

beforeEach(async () => {
  await seedConversionRate(db, 'invariant-rate', 1000);
});

describe('invariante: ledger igual à carteira, no total e por origem', () => {
  it('vale em cada passo dos fluxos reais (franquia, consumo, cota, refund, recarga)', async () => {
    await subscriberOnFreeQuota();
  });

  it('vale depois da renovação mensal com cota diferente de zero', async () => {
    const uid = await subscriberOnFreeQuota();

    await creditAllowance(db, { uid, periodId: '2027-01', allowanceNanoUsd: 1_000 });

    const wallet = await readWallet(db, uid);
    expect(wallet.franchiseMicropoints).toBe(1_000);
    expect(wallet.freeQuotaMicropoints).toBe(30_000 - 200);
    await expectInvariant(uid);
  });

  it('vale depois do fechamento de conta com cota diferente de zero: tudo volta a zero', async () => {
    const uid = await subscriberOnFreeQuota();

    await db.runTransaction((tx) => closeWalletInTransaction(tx, db, uid, `closure-${uid}`));

    expect(await ledgerTotals(uid)).toEqual({ total: 0, franchise: 0, topup: 0, freeQuota: 0 });
    await expectInvariant(uid);
  });
});
