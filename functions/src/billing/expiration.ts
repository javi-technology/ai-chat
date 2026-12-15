import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { createLedgerEntry } from './ledger';
import { expireLots } from './lots';
import { walletLots, withLots, type Wallet } from './wallet';

/**
 * Passe de vencimento (#91) dentro da transação que já leu a carteira: lança
 * uma baixa `expiration` por pacote vencido com saldo não usado (id
 * `expiration-<pacote>-<n>_expiration`, determinístico, então a transação
 * concorrente que repetir a baixa falha e é refeita sobre a carteira nova) e
 * devolve a carteira sem esse saldo. O bloqueio das reservas abertas fica
 * retido no pacote vencido (regra (a), `expireLots`). Sem baixa, devolve
 * `null` e nada é escrito. Só escreve no ledger; quem grava a carteira é o
 * chamador.
 */
export function applyExpirations(
  tx: Transaction,
  db: Firestore,
  uid: string,
  wallet: Wallet,
  now: Date,
): Wallet | null {
  const lots = walletLots(wallet);
  const { lots: after, writeOffs } = expireLots(lots, wallet.heldMicropoints, now.getTime());
  if (writeOffs.length === 0 && after.length === lots.length) return null;
  for (const { lotId, seq, micropoints } of writeOffs) {
    createLedgerEntry(tx, db, {
      uid,
      type: 'expiration',
      requestId: `expiration-${lotId}-${String(seq)}`,
      lotId,
      amountMicropoints: -micropoints,
      franchiseMicropoints: -micropoints,
      topupMicropoints: 0,
      costNanoUsd: null,
      conversionRateId: null,
      pointsPerUsd: null,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
  }
  return withLots(wallet, after);
}
