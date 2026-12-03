import type { Firestore } from 'firebase-admin/firestore';
import { nanoUsdToMicropoints } from './conversion';
import { readCurrentConversionRate } from './conversion-rate';
import { createLedgerEntry, ledgerEntryRef } from './ledger';
import { availableBalance, freeQuotaBalance, readWalletInTransaction, writeWallet } from './wallet';

/**
 * Cota diária do Free para o assinante que zerou (bloco 2): quando o saldo do
 * plano não paga nem a mensagem com o modelo do Free mais barato, o assinante
 * recebe a cota do Free do dia (`plans/free`), que só paga modelos do Free.
 */
export interface FreeQuotaInput {
  uid: string;
  /** Dia da cota, `AAAA-MM-DD` em America/Sao_Paulo. */
  periodId: string;
  /** Cota do Free em US$ de inferência (`plans/free.allowanceNanoUsd`). */
  allowanceNanoUsd: number;
  /** Pior caso desta mensagem com o modelo do Free mais barato; `null` sem modelo do Free. */
  cheapestFreeWorstCaseNanoUsd: number | null;
}

/** Gatilho (bloco 2): o saldo livre do plano não cobre a mensagem mais barata do Free. */
export function shouldGrantFreeQuota(
  planAvailableMicropoints: number,
  cheapestFreeMessageMicropoints: number,
): boolean {
  return planAvailableMicropoints < cheapestFreeMessageMicropoints;
}

/** Valor (bloco 2): completa o saldo da cota até a cota do dia. */
export function freeQuotaCreditMicropoints(
  quotaMicropoints: number,
  availableMicropoints: number,
): number {
  return Math.max(0, quotaMicropoints - availableMicropoints);
}

/**
 * Concede a cota do dia quando o gatilho vale: lançamento `allowance` de
 * `source: 'free_quota'` e id único `allowance-free-AAAA-MM-DD` (uma por dia,
 * mesmo gasta), creditado no saldo separado `freeQuotaMicropoints`, que só
 * reserva de modelo do Free usa. O gatilho olha só o saldo pago.
 */
export async function grantFreeQuota(db: Firestore, input: FreeQuotaInput): Promise<void> {
  const { uid, periodId } = input;
  const requestId = `allowance-free-${periodId}`;
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, requestId, 'allowance'));
    const rate = await readCurrentConversionRate(tx, db);
    if (existing.exists || input.cheapestFreeWorstCaseNanoUsd === null) return;

    const cheapest = nanoUsdToMicropoints(input.cheapestFreeWorstCaseNanoUsd, rate.pointsPerUsd);
    if (!shouldGrantFreeQuota(availableBalance(wallet), cheapest)) return;

    const quota = nanoUsdToMicropoints(input.allowanceNanoUsd, rate.pointsPerUsd);
    const current = freeQuotaBalance(wallet);
    const credit = freeQuotaCreditMicropoints(quota, current);
    createLedgerEntry(tx, db, {
      uid,
      type: 'allowance',
      source: 'free_quota',
      requestId,
      amountMicropoints: credit,
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      freeQuotaMicropoints: credit,
      costNanoUsd: null,
      ...rate,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    writeWallet(tx, db, uid, {
      ...wallet,
      freeQuotaMicropoints: current + credit,
      freeQuotaPeriodId: periodId,
    });
  });
}
