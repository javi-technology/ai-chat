import { randomUUID } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { closeWalletInTransaction } from '../billing/account-closure';
import { accountDeletionRef } from './deletion-marker';
import { profileRef } from './profile';

/**
 * Coleção das conversas (`conversations/{id}` com o campo `uid` e a
 * subcoleção `messages`). O chat (#9) grava nela; a exclusão apaga daqui.
 */
export const CONVERSATIONS = 'conversations';

/**
 * Exclusão imediata e definitiva da conta no ai-chat (retenção da #6): apaga
 * `users/{uid}`, a carteira, as conversas e as mensagens; o ledger fica, sem
 * conteúdo pessoal. O login **não** é apagado nem as sessões revogadas: o
 * Firebase Auth do `javitech-8797d` é compartilhado com outros apps (decisão
 * da #8), então só o web do ai-chat sai da conta (signOut local), e quem
 * voltar entra como usuário novo do ai-chat.
 * Idempotente: repetir depois de uma falha parcial conclui o que faltou, e a
 * rodada agendada (`completePendingDeletions`) faz o mesmo sozinha.
 */
export async function deleteAccount(db: Firestore, uid: string): Promise<void> {
  // Primeiro a carteira e o perfil, juntos com o marcador: sem perfil o chat
  // já nega acesso, e se houver reserva em aberto nada é apagado.
  await db.runTransaction(async (tx) => {
    await closeWalletInTransaction(tx, db, uid, `closure-${randomUUID()}`);
    tx.delete(profileRef(db, uid));
    tx.set(accountDeletionRef(db, uid), { uid, requestedAt: FieldValue.serverTimestamp() });
  });
  await finishDeletion(db, uid);
}

/** Apaga as conversas e, por último, o marcador. */
async function finishDeletion(db: Firestore, uid: string): Promise<void> {
  const conversations = await db.collection(CONVERSATIONS).where('uid', '==', uid).get();
  for (const conversation of conversations.docs) {
    await db.recursiveDelete(conversation.ref);
  }
  await accountDeletionRef(db, uid).delete();
  logger.info('account.deleted', { uid, conversations: conversations.size });
}

/** Rodada agendada: conclui as exclusões que falharam depois da transação. */
export async function completePendingDeletions(db: Firestore): Promise<void> {
  const pending = await db.collection('accountDeletions').get();
  for (const marker of pending.docs) {
    try {
      await finishDeletion(db, marker.id);
    } catch (error) {
      logger.error('account.deletion_retry_failed', {
        uid: marker.id,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}
