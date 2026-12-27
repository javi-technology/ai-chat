import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  IMAGE_INTENT_KIND,
  imageIntentRequestSchema,
  titleFromFirstMessage,
  type ImageIntentResponse,
} from '@ai-chat/shared';
import { CONVERSATIONS } from '../account/deletion';
import { imageIntentNotPendingError, invalidRequestError } from '../errors';
import {
  attachmentsOf,
  conversationNotFoundError,
  conversationRef,
  FAILED_IMAGE_FIELD,
  idempotentId,
  messagesOf,
  requireActiveAccount,
  resolvePendingIntent,
  type NewAttachment,
  type StoredAttachment,
  type StoredMessage,
} from './conversations';
import { validateImage } from './images';

/**
 * Cartão de desambiguação (#152): o prompt ambíguo fica na conversa como uma
 * mensagem `kind: 'image_intent'`, que a tela mostra com "Gerar imagem" e
 * "Responder em texto", sem padrão nem prazo. Fica no servidor para valer
 * entre dispositivos e depois de recarregar.
 *
 * A conversa guarda o cartão pendente em `pendingIntentId`, e toda transação
 * que grava mensagem o resolve (`resolvePendingIntent`): a escolha o marca
 * `image` ou `text`, qualquer outra mensagem ou cartão o marca `dismissed`.
 * Duas escolhas concorrentes disputam o mesmo campo, e só uma grava.
 */

/** Corpo do cartão, com a imagem conferida pelos bytes antes do schema (#83). */
export function parseImageIntent(body: unknown) {
  const raw = body as { images?: unknown } | null;
  const rawImages: unknown[] = Array.isArray(raw?.images) ? (raw.images as unknown[]) : [];
  const types = rawImages.map((image) => {
    const dataUrl = (image as { dataUrl?: unknown } | null)?.dataUrl;
    return typeof dataUrl === 'string' ? validateImage(dataUrl).mimeType : null;
  });
  const parsed = imageIntentRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequestError();
  const images: NewAttachment[] = (parsed.data.images ?? []).map((image, index) => {
    const mimeType = types[index];
    if (!mimeType) throw invalidRequestError();
    return { ...image, mimeType };
  });
  return { requestId: parsed.data.requestId, prompt: parsed.data.prompt, images };
}

/**
 * Grava o cartão pendente, descartando o anterior da conversa. Sem conversa
 * (chat novo), ela nasce com o cartão e o título do prompt. Os ids saem do
 * `requestId`: repetir o pedido devolve o mesmo cartão sem gravar de novo.
 */
export async function createImageIntent(
  db: Firestore,
  {
    uid,
    conversationId,
    requestId,
    prompt,
    images,
    now,
  }: {
    uid: string;
    conversationId: string | null;
    requestId: string;
    prompt: string;
    images: readonly NewAttachment[];
    now: Date;
  },
): Promise<ImageIntentResponse> {
  const id = idempotentId(uid, `image-intent:${requestId}`);
  const conversation =
    conversationId === null
      ? db.collection(CONVERSATIONS).doc(id)
      : conversationRef(db, conversationId);
  const card = messagesOf(db, conversation.id).doc(id);
  const at = Timestamp.fromDate(now);
  const attachments = images.map((image) => ({
    ref: attachmentsOf(db, conversation.id).doc(),
    image,
  }));
  return db.runTransaction(async (tx) => {
    await requireActiveAccount(tx, db, uid);
    const existing = await tx.get(conversation);
    if (conversationId !== null && (!existing.exists || existing.get('uid') !== uid)) {
      throw conversationNotFoundError();
    }
    if ((await tx.get(card)).exists) return { conversationId: conversation.id, intentId: id };
    const position =
      conversationId === null ? 0 : ((existing.get('messageCount') as number | undefined) ?? 0);
    const replaced =
      conversationId === null ? {} : resolvePendingIntent(tx, db, existing, undefined);
    const stored: StoredMessage = {
      role: 'user',
      kind: IMAGE_INTENT_KIND,
      intent: 'pending',
      content: prompt,
      status: 'complete',
      position,
      requestId,
      modelId: '',
      createdAt: at,
      ...(attachments.length === 0
        ? {}
        : {
            attachments: attachments.map(({ ref, image: { mimeType, width, height } }) => ({
              id: ref.id,
              mimeType,
              width,
              height,
            })),
          }),
    };
    tx.create(card, stored);
    for (const { ref, image } of attachments) {
      tx.create(ref, { ...image, messageId: id, createdAt: at });
    }
    const fields = { messageCount: position + 1, updatedAt: at, pendingIntentId: id };
    if (conversationId === null) {
      tx.create(conversation, {
        uid,
        title: titleFromFirstMessage(prompt),
        createdAt: at,
        ...fields,
      });
    } else {
      tx.update(conversation, {
        ...replaced,
        ...fields,
        // Outra mensagem (#152): a descrição que falhou deixa de valer.
        [FAILED_IMAGE_FIELD]: FieldValue.delete(),
      });
    }
    return { conversationId: conversation.id, intentId: id };
  });
}

/** Cartão pendente, com o prompt e a imagem guardada para o caminho do texto. */
export interface PendingIntent {
  prompt: string;
  images: NewAttachment[];
}

/**
 * Conferência antecipada da escolha, antes do classificador e da reserva: a
 * recusa sai sem custo. A que vale contra escolhas concorrentes é a da
 * transação que grava a mensagem (`resolvePendingIntent`). O prompt mandado
 * precisa ser o do cartão.
 */
export async function readPendingIntent(
  db: Firestore,
  conversationId: string | null,
  intentId: string,
  prompt: string,
): Promise<PendingIntent> {
  if (conversationId === null) throw imageIntentNotPendingError();
  const conversation = await conversationRef(db, conversationId).get();
  if (conversation.get('pendingIntentId') !== intentId) throw imageIntentNotPendingError();
  const card = await messagesOf(db, conversationId).doc(intentId).get();
  const stored = card.data() as StoredMessage | undefined;
  if (stored?.kind !== IMAGE_INTENT_KIND) throw imageIntentNotPendingError();
  if (stored.content !== prompt.trim()) throw invalidRequestError();
  const images = await Promise.all(
    (stored.attachments ?? []).map(async ({ id, mimeType, width, height }: StoredAttachment) => {
      const doc = await attachmentsOf(db, conversationId).doc(id).get();
      const dataUrl = doc.get('dataUrl') as string | undefined;
      if (typeof dataUrl !== 'string') throw imageIntentNotPendingError();
      return { dataUrl, mimeType, width, height };
    }),
  );
  return { prompt: stored.content, images };
}
