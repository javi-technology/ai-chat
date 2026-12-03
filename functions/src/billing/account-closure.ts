import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { accountDeletionBlockedError } from '../errors';
import type { ReservationStatus } from './reservation';
import { createLedgerEntry } from './ledger';
import { freeQuotaBalance, readWalletInTransaction, walletRef } from './wallet';

/** Reservas que ainda vão mexer na carteira (acerto ou reconciliação). */
const BLOCKING_STATUSES: ReservationStatus[] = ['open', 'pending_cost'];

/**
 * Parte do billing na exclusão de conta: lança `account_closure` zerando
 * franquia e recarga (o ledger continua somando o saldo da carteira, que deixa
 * de existir), apaga `wallets/{uid}` e mantém o ledger (sem conteúdo pessoal,
 * retenção da #6). `closureId` identifica o fechamento no ledger. Recusa enquanto houver
 * reserva `open` ou `pending_cost`, para o acerto e a reconciliação não
 * ficarem sem carteira. Lê a carteira para serializar com a reserva, que
 * também começa por ela. Só faz leituras antes da escrita, então o chamador
 * pode somar as próprias escritas na mesma transação.
 */
export async function closeWalletInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
  closureId: string,
): Promise<void> {
  const wallet = await readWalletInTransaction(tx, db, uid);
  const blocking = await tx.get(
    db
      .collection('reservations')
      .where('uid', '==', uid)
      .where('status', 'in', BLOCKING_STATUSES)
      .limit(1),
  );
  if (!blocking.empty) throw accountDeletionBlockedError();
  const quota = freeQuotaBalance(wallet);
  const amount = wallet.franchiseMicropoints + wallet.topupMicropoints + quota;
  if (wallet.franchiseMicropoints !== 0 || wallet.topupMicropoints !== 0 || quota !== 0) {
    createLedgerEntry(tx, db, {
      uid,
      type: 'account_closure',
      requestId: closureId,
      amountMicropoints: -amount,
      franchiseMicropoints: -wallet.franchiseMicropoints,
      topupMicropoints: -wallet.topupMicropoints,
      ...(quota === 0 ? {} : { freeQuotaMicropoints: -quota }),
      costNanoUsd: null,
      conversionRateId: null,
      pointsPerUsd: null,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
  }
  tx.delete(walletRef(db, uid));
}
