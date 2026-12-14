import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { CONVERSATIONS } from '../account/deletion';
import { accountDeletionRef } from '../account/deletion-marker';
import { profileRef } from '../account/profile';
import { titleFromFirstMessage, type AcceptedImageType } from '@ai-chat/shared';
import { accountDeletionPendingError, HttpError, profileRequiredError } from '../errors';

/**
 * `conversations/{id}` (campo `uid`) e a subcoleção `messages`, no formato
 * que a exclusão de conta já apaga (`account/deletion.ts`). Só as Functions
 * escrevem; o cliente lê pelas rules.
 */
export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  /**
   * `complete`: resposta inteira; `interrupted`: o usuário cancelou ou a
   * conexão caiu; `error`: o provedor falhou no meio. A mensagem do usuário é
   * sempre `complete`.
   */
  status: 'complete' | 'interrupted' | 'error';
  /** Ordem na conversa (0, 1, 2…). */
  position: number;
  requestId: string;
  /** Modelo do catálogo pedido. */
  modelId: string;
  /** Imagens da mensagem do usuário (#83): só a referência; o dado fica em `attachments`. */
  attachments?: StoredAttachment[];
  createdAt: Timestamp;
}

/** Referência a `conversations/{id}/attachments/{attachmentId}` na mensagem. */
export interface StoredAttachment {
  id: string;
  mimeType: AcceptedImageType;
  width: number;
  height: number;
}

/** Imagem já validada, pronta para gravar. */
export interface NewAttachment {
  dataUrl: string;
  mimeType: AcceptedImageType;
  width: number;
  height: number;
  /**
   * Descrição em texto feita para o modelo sem visão (#85): fica no anexo e
   * volta ao contexto nos turnos seguintes; nunca vira mensagem.
   */
  description?: string;
}

export function conversationNotFoundError(): HttpError {
  return new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversa não encontrada.');
}

function conversationRef(db: Firestore, id: string) {
  return db.collection(CONVERSATIONS).doc(id);
}

function messagesOf(db: Firestore, conversationId: string) {
  return conversationRef(db, conversationId).collection('messages');
}

/**
 * Imagens da conversa (#83), uma por documento (data URL abaixo de 1 MiB).
 * Ficam sob a conversa: apagar a conversa ou a conta (`recursiveDelete`)
 * apaga junto.
 */
function attachmentsOf(db: Firestore, conversationId: string) {
  return conversationRef(db, conversationId).collection('attachments');
}

/** Data URLs dos anexos pedidos; anexo que não existe fica de fora do mapa. */
export async function attachmentDataUrls(
  db: Firestore,
  conversationId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const collection = attachmentsOf(db, conversationId);
  const docs = await db.getAll(...ids.map((id) => collection.doc(id)));
  const urls = new Map<string, string>();
  for (const doc of docs) {
    const dataUrl: unknown = doc.get('dataUrl');
    if (doc.exists && typeof dataUrl === 'string') urls.set(doc.id, dataUrl);
  }
  return urls;
}

/**
 * Descrições em texto dos anexos pedidos (#85), sem ler a imagem; anexo sem
 * descrição (ou que não existe) fica de fora do mapa.
 */
export async function attachmentDescriptions(
  db: Firestore,
  conversationId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const collection = attachmentsOf(db, conversationId);
  const docs = await db.getAll(...ids.map((id) => collection.doc(id)), {
    fieldMask: ['description'],
  });
  const descriptions = new Map<string, string>();
  for (const doc of docs) {
    const description: unknown = doc.get('description');
    if (doc.exists && typeof description === 'string' && description !== '') {
      descriptions.set(doc.id, description);
    }
  }
  return descriptions;
}

/**
 * Confere, na transação que grava conteúdo, que a conta segue ativa: o
 * `requireAiChatUser` não é transacional, e uma requisição que passou dele um
 * instante antes da exclusão (#8) deixaria conversa órfã com conteúdo pessoal.
 */
async function requireActiveAccount(tx: Transaction, db: Firestore, uid: string): Promise<void> {
  const [profile, deletion] = await Promise.all([
    tx.get(profileRef(db, uid)),
    tx.get(accountDeletionRef(db, uid)),
  ]);
  if (deletion.exists) throw accountDeletionPendingError();
  if (!profile.exists) throw profileRequiredError();
}

export async function requireOwnConversation(
  db: Firestore,
  uid: string,
  id: string,
): Promise<void> {
  const doc = await conversationRef(db, id).get();
  if (!doc.exists || doc.get('uid') !== uid) throw conversationNotFoundError();
}

export async function renameConversation(
  db: Firestore,
  uid: string,
  id: string,
  title: string,
): Promise<void> {
  await requireOwnConversation(db, uid, id);
  await conversationRef(db, id).update({ title });
}

export async function deleteConversation(db: Firestore, uid: string, id: string): Promise<void> {
  await requireOwnConversation(db, uid, id);
  await db.recursiveDelete(conversationRef(db, id));
}

/** Mensagens da conversa em ordem, para montar o contexto. */
export async function listMessages(
  db: Firestore,
  conversationId: string,
): Promise<StoredMessage[]> {
  const snapshot = await messagesOf(db, conversationId).orderBy('position').get();
  return snapshot.docs.map((doc) => doc.data() as StoredMessage);
}

export interface MessageSlots {
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  /** Posição reservada para a resposta (logo depois da mensagem do usuário). */
  assistantPosition: number;
}

/**
 * Grava a mensagem do usuário e reserva a posição seguinte para a resposta,
 * em transação sobre a conversa (dois envios não pegam a mesma posição), com
 * a conta ainda ativa (perfil e sem exclusão pendente).
 *
 * Sem `conversationId` (chat novo), a conversa nasce nesta mesma transação,
 * com o título da primeira mensagem: só depois de todas as checagens do envio,
 * então um envio recusado nunca deixa conversa vazia.
 */
export async function appendUserMessage(
  db: Firestore,
  uid: string,
  conversationId: string | null,
  {
    images = [],
    ...message
  }: { content: string; requestId: string; modelId: string; images?: readonly NewAttachment[] },
  now: Date,
): Promise<MessageSlots> {
  const conversation =
    conversationId === null
      ? db.collection(CONVERSATIONS).doc()
      : conversationRef(db, conversationId);
  const messages = conversation.collection('messages');
  const user = messages.doc();
  const assistant = messages.doc();
  const at = Timestamp.fromDate(now);
  const attachments = images.map((image) => ({
    ref: conversation.collection('attachments').doc(),
    image,
  }));
  return db.runTransaction(async (tx) => {
    await requireActiveAccount(tx, db, uid);
    let position = 0;
    if (conversationId !== null) {
      const doc = await tx.get(conversation);
      if (!doc.exists || doc.get('uid') !== uid) throw conversationNotFoundError();
      position = (doc.get('messageCount') as number | undefined) ?? 0;
    }
    const stored: StoredMessage = {
      role: 'user',
      status: 'complete',
      position,
      createdAt: at,
      ...message,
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
    tx.create(user, stored);
    for (const { ref, image } of attachments) {
      tx.create(ref, { ...image, messageId: user.id, createdAt: at });
    }
    if (conversationId === null) {
      tx.create(conversation, {
        uid,
        title: titleFromFirstMessage(message.content),
        messageCount: 2,
        createdAt: at,
        updatedAt: at,
      });
    } else {
      tx.update(conversation, { messageCount: position + 2, updatedAt: at });
    }
    return {
      conversationId: conversation.id,
      userMessageId: user.id,
      assistantMessageId: assistant.id,
      assistantPosition: position + 1,
    };
  });
}

export interface AssistantMessage {
  content: string;
  status: StoredMessage['status'];
  requestId: string;
  modelId: string;
  /** Modelo efetivamente servido, quando o stream informou. */
  servedModel: string | null;
}

/**
 * Grava a resposta na posição reservada. Se a conversa foi apagada durante o
 * stream, não recria nada.
 */
export async function saveAssistantMessage(
  db: Firestore,
  conversationId: string,
  slots: MessageSlots,
  message: AssistantMessage,
  now: Date,
): Promise<void> {
  const conversation = conversationRef(db, conversationId);
  const at = Timestamp.fromDate(now);
  await db.runTransaction(async (tx) => {
    if (!(await tx.get(conversation)).exists) return;
    tx.set(messagesOf(db, conversationId).doc(slots.assistantMessageId), {
      role: 'assistant',
      position: slots.assistantPosition,
      createdAt: at,
      ...message,
    });
    tx.update(conversation, { updatedAt: at });
  });
}
