import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { accountDeletionBlockedError } from '../errors';
import type { ReservationStatus } from './reservation';
import { readWalletInTransaction, walletRef } from './wallet';

/** Reservas que ainda vão mexer na carteira (acerto ou reconciliação). */
const BLOCKING_STATUSES: ReservationStatus[] = ['open', 'pending_cost'];

/**
 * Parte do billing na exclusão de conta: apaga `wallets/{uid}` e mantém o
 * ledger (sem conteúdo pessoal, retenção da #6). Recusa enquanto houver
 * reserva `open` ou `pending_cost`, para o acerto e a reconciliação não
 * ficarem sem carteira. Lê a carteira para serializar com a reserva, que
 * também começa por ela. Só faz leituras antes da escrita, então o chamador
 * pode somar as próprias escritas na mesma transação.
 */
export async function closeWalletInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<void> {
  await readWalletInTransaction(tx, db, uid);
  const blocking = await tx.get(
    db
      .collection('reservations')
      .where('uid', '==', uid)
      .where('status', 'in', BLOCKING_STATUSES)
      .limit(1),
  );
  if (!blocking.empty) throw accountDeletionBlockedError();
  tx.delete(walletRef(db, uid));
}
