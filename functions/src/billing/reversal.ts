import type { Firestore } from 'firebase-admin/firestore';
import { applyExpirations } from './expiration';
import { createLedgerEntry, ledgerEntryRef, type PaymentReference } from './ledger';
import {
  availableBalance,
  readWalletInTransaction,
  walletLots,
  withLots,
  writeWallet,
} from './wallet';

/** Valor retirado com sinal, sem `-0` no ledger. */
function negative(micropoints: number): number {
  return micropoints === 0 ? 0 : -micropoints;
}

export interface PaymentReversalInput {
  uid: string;
  /** Id do lançamento (`<reversalId>_payment_reversal`): uma reversão por cobrança. */
  reversalId: string;
  cause: 'refund' | 'dispute';
  /** Pacotes de franquia que a cobrança concedeu (assinatura). */
  lotIds: readonly string[];
  /** Lançamento `top_up` que a cobrança creditou (recarga). */
  topUpRequestId?: string;
  reference: PaymentReference;
  now: Date;
}

/**
 * Reembolso ou contestação de uma cobrança (#10): retira os créditos não
 * usados que ela deu, os pacotes de franquia dela ou a recarga, sem deixar
 * saldo negativo: nunca retira mais que o saldo livre (o reservado continua
 * coberto). Um lançamento `payment_reversal` por cobrança, idempotente pelo
 * id; gravado mesmo zerado, para a reversão ficar registrada.
 */
export async function reversePaymentCredits(
  db: Firestore,
  input: PaymentReversalInput,
): Promise<void> {
  const { uid, reversalId, cause, lotIds, topUpRequestId, reference, now } = input;
  await db.runTransaction(async (tx) => {
    const read = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, reversalId, 'payment_reversal'));
    const topUp = topUpRequestId
      ? await tx.get(ledgerEntryRef(db, uid, topUpRequestId, 'top_up'))
      : null;

    const expired = applyExpirations(tx, db, uid, read, now);
    let wallet = expired ?? read;
    if (existing.exists) {
      if (expired) writeWallet(tx, db, uid, wallet);
      return;
    }

    let free = Math.max(0, availableBalance(wallet));
    const taken: string[] = [];
    let franchise = 0;
    const lots = walletLots(wallet).map((lot) => {
      if (!lotIds.includes(lot.id) || lot.micropoints <= 0) return lot;
      const take = Math.min(lot.micropoints, free);
      if (take === 0) return lot;
      free -= take;
      franchise += take;
      taken.push(lot.id);
      return { ...lot, micropoints: lot.micropoints - take };
    });
    const credited: unknown = topUp?.get('topupMicropoints');
    const topup =
      typeof credited === 'number' && credited > 0
        ? Math.min(credited, Math.max(wallet.topupMicropoints, 0), free)
        : 0;

    createLedgerEntry(tx, db, {
      uid,
      type: 'payment_reversal',
      requestId: reversalId,
      source: cause,
      ...reference,
      ...(taken.length > 0 ? { lotIds: taken } : {}),
      amountMicropoints: negative(franchise + topup),
      franchiseMicropoints: negative(franchise),
      topupMicropoints: negative(topup),
      costNanoUsd: null,
      conversionRateId: null,
      pointsPerUsd: null,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    if (franchise > 0) wallet = withLots(wallet, lots);
    if (topup > 0) wallet = { ...wallet, topupMicropoints: wallet.topupMicropoints - topup };
    if (franchise > 0 || topup > 0 || expired) writeWallet(tx, db, uid, wallet);
  });
}
