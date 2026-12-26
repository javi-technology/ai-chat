import { randomUUID } from 'node:crypto';
import { FieldPath, FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { closeWalletInTransaction } from '../billing/account-closure';
import { accountDeletionRef } from './deletion-marker';
import { profileRef } from './profile';
import { userImagesPrefix, type ImageStore } from '../storage/image-store';

/**
 * Coleção das conversas (`conversations/{id}` com o campo `uid` e a
 * subcoleção `messages`). O chat (#9) grava nela; a exclusão apaga daqui.
 */
export const CONVERSATIONS = 'conversations';

/**
 * `imageQuotas/{uid}`: a imagem grátis do dia do Free (#126), gravada pelo chat
 * (`chat/image-requests.ts`). Sobrevive à exclusão, como o marcador de
 * franquia no ledger: o login não é apagado, quem se recadastra volta no mesmo
 * uid e, sem ela, ganharia outra imagem grátis no mesmo dia. Não tem dado
 * pessoal (pedido, dia, status, plano e custo).
 */
export const IMAGE_QUOTAS = 'imageQuotas';

/**
 * Exclusão imediata e definitiva da conta no ai-chat (retenção da #6): apaga
 * `users/{uid}`, a carteira, as conversas e as mensagens; o ledger fica, sem
 * conteúdo pessoal. A cota de imagem (`IMAGE_QUOTAS`) também fica. O login
 * **não** é apagado nem as sessões revogadas: o Firebase Auth do
 * `javitech-8797d` é compartilhado com outros apps (decisão da #8), então só o
 * web do ai-chat sai da conta (signOut local), e quem voltar entra como
 * usuário novo do ai-chat.
 * Idempotente: repetir depois de uma falha parcial conclui o que faltou, e a
 * rodada agendada (`completePendingDeletions`) faz o mesmo sozinha.
 */
/**
 * Cancela a assinatura paga do usuário (#10). Roda em toda conclusão da
 * exclusão, antes de apagar o marcador: se falhar, a próxima tentativa (ou a
 * rodada agendada) cancela.
 */
export type CancelSubscription = (uid: string) => Promise<void>;

export async function deleteAccount(
  db: Firestore,
  uid: string,
  cancelSubscription: CancelSubscription,
  images: ImageStore,
): Promise<void> {
  // Primeiro a carteira e o perfil, juntos com o marcador: sem perfil o chat
  // já nega acesso, e se houver reserva em aberto nada é apagado.
  await db.runTransaction(async (tx) => {
    await closeWalletInTransaction(tx, db, uid, `closure-${randomUUID()}`);
    tx.delete(profileRef(db, uid));
    tx.set(accountDeletionRef(db, uid), { uid, requestedAt: FieldValue.serverTimestamp() });
  });
  await finishDeletion(db, uid, cancelSubscription, images);
}

/**
 * Cancela a assinatura, apaga as imagens geradas no Storage (#126), as
 * conversas e, por último, o marcador.
 */
async function finishDeletion(
  db: Firestore,
  uid: string,
  cancelSubscription: CancelSubscription,
  images: ImageStore,
): Promise<void> {
  await cancelSubscription(uid);
  await images.deletePrefix(userImagesPrefix(uid));
  const conversations = await db.collection(CONVERSATIONS).where('uid', '==', uid).get();
  for (const conversation of conversations.docs) {
    await db.recursiveDelete(conversation.ref);
  }
  await accountDeletionRef(db, uid).delete();
  logger.info('account.deleted', { uid, conversations: conversations.size });
}

/** Marcadores lidos por página na rodada agendada. */
const BATCH_SIZE = 100;

/**
 * Rodada agendada: conclui as exclusões que falharam depois da transação.
 * Percorre `accountDeletions` em páginas (ordem do id), sem ler a coleção
 * inteira de uma vez; um marcador que falhar de novo fica para a próxima.
 */
export async function completePendingDeletions(
  db: Firestore,
  {
    batchSize = BATCH_SIZE,
    cancelSubscription,
    images,
  }: { batchSize?: number; cancelSubscription: CancelSubscription; images: ImageStore },
): Promise<void> {
  const markers = db.collection('accountDeletions').orderBy(FieldPath.documentId());
  let lastId: string | null = null;
  for (;;) {
    const page = await (lastId === null ? markers : markers.startAfter(lastId))
      .limit(batchSize)
      .get();
    for (const marker of page.docs) {
      try {
        await finishDeletion(db, marker.id, cancelSubscription, images);
      } catch (error) {
        logger.error('account.deletion_retry_failed', {
          uid: marker.id,
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
    if (page.size < batchSize) return;
    lastId = page.docs[page.docs.length - 1]?.id ?? null;
    if (lastId === null) return;
  }
}
