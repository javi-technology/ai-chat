import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { closeWalletInTransaction } from '../billing/account-closure';
import { profileRef } from './profile';

/**
 * Coleção das conversas (`conversations/{id}` com o campo `uid` e a
 * subcoleção `messages`). O chat (#9) grava nela; a exclusão apaga daqui.
 */
export const CONVERSATIONS = 'conversations';

export interface DeleteAccountDeps {
  /** Revoga os refresh tokens do usuário no Firebase Auth. */
  revokeSessions: (uid: string) => Promise<void>;
  /**
   * Remove o usuário do Firebase Auth. Passo isolado e ainda **não ligado**
   * na API: o Auth do `javitech-8797d` é compartilhado com outros apps, e se
   * a exclusão do ai-chat apaga o login é decisão de produto pendente.
   */
  deleteAuthUser?: (uid: string) => Promise<void>;
}

/**
 * Exclusão imediata e definitiva da conta no ai-chat (retenção da #6): apaga
 * `users/{uid}`, a carteira, as conversas e as mensagens; o ledger fica, sem
 * conteúdo pessoal. Idempotente: repetir depois de uma falha parcial conclui
 * o que faltou.
 */
export async function deleteAccount(
  db: Firestore,
  uid: string,
  { revokeSessions, deleteAuthUser }: DeleteAccountDeps,
): Promise<void> {
  // Primeiro a carteira e o perfil, juntos: sem perfil o chat já nega acesso,
  // e se houver reserva em aberto nada é apagado.
  await db.runTransaction(async (tx) => {
    await closeWalletInTransaction(tx, db, uid);
    tx.delete(profileRef(db, uid));
  });

  const conversations = await db.collection(CONVERSATIONS).where('uid', '==', uid).get();
  for (const conversation of conversations.docs) {
    await db.recursiveDelete(conversation.ref);
  }

  await revokeSessions(uid);
  if (deleteAuthUser) await deleteAuthUser(uid);

  logger.info('account.deleted', { uid, conversations: conversations.size });
}
