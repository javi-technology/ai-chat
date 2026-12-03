import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { closeWalletInTransaction } from '../billing/account-closure';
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
 * Idempotente: repetir depois de uma falha parcial conclui o que faltou.
 */
export async function deleteAccount(db: Firestore, uid: string): Promise<void> {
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

  logger.info('account.deleted', { uid, conversations: conversations.size });
}
