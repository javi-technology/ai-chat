import type { Firestore } from 'firebase-admin/firestore';
import { nanoUsdToMicropoints } from './conversion';
import { readCurrentConversionRate } from './conversion-rate';
import { createLedgerEntry, ledgerEntryRef } from './ledger';
import { readWalletInTransaction, writeWallet, type Wallet } from './wallet';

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

/** Valor (bloco 2): completa o saldo livre até a cota do dia. */
export function freeQuotaCreditMicropoints(
  quotaMicropoints: number,
  availableMicropoints: number,
): number {
  return Math.max(0, quotaMicropoints - availableMicropoints);
}

/** A carteira está na cota do Free do dia `periodId`. */
export function isFreeQuotaActive(wallet: Wallet, periodId: string): boolean {
  return wallet.freeQuotaPeriodId === periodId;
}

/**
 * Concede a cota do dia quando o gatilho vale, com o lançamento `allowance`
 * de `source: 'free_quota'` e id único `allowance-free-AAAA-MM-DD`
 * (idempotente: uma por dia, mesmo gasta). Devolve se a cota do dia está
 * ativa. Sobra de cota de outro dia não conta como saldo do plano.
 */
export async function grantFreeQuota(db: Firestore, input: FreeQuotaInput): Promise<boolean> {
  const { uid, periodId } = input;
  const requestId = `allowance-free-${periodId}`;
  return db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, requestId, 'allowance'));
    const rate = await readCurrentConversionRate(tx, db);
    if (isFreeQuotaActive(wallet, periodId)) return true;
    if (existing.exists || input.cheapestFreeWorstCaseNanoUsd === null) return false;

    const free = wallet.franchiseMicropoints + wallet.topupMicropoints - wallet.heldMicropoints;
    const staleQuota = wallet.freeQuotaPeriodId === undefined ? 0 : wallet.franchiseMicropoints;
    const cheapest = nanoUsdToMicropoints(input.cheapestFreeWorstCaseNanoUsd, rate.pointsPerUsd);
    if (!shouldGrantFreeQuota(free - staleQuota, cheapest)) return false;

    const quota = nanoUsdToMicropoints(input.allowanceNanoUsd, rate.pointsPerUsd);
    const credit = freeQuotaCreditMicropoints(quota, free);
    if (credit <= 0) return false;

    createLedgerEntry(tx, db, {
      uid,
      type: 'allowance',
      source: 'free_quota',
      requestId,
      amountMicropoints: credit,
      franchiseMicropoints: credit,
      topupMicropoints: 0,
      costNanoUsd: null,
      ...rate,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    writeWallet(tx, db, uid, {
      ...wallet,
      franchiseMicropoints: wallet.franchiseMicropoints + credit,
      freeQuotaPeriodId: periodId,
    });
    return true;
  });
}
