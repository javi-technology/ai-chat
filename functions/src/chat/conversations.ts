import { createHash } from 'node:crypto';
import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { CONVERSATIONS } from '../account/deletion';
import { accountDeletionRef } from '../account/deletion-marker';
import { profileRef } from '../account/profile';
import {
  IMAGE_INTENT_KIND,
  titleFromFirstMessage,
  type AcceptedImageType,
  type ImageIntentState,
  type ModelFallback,
} from '@ai-chat/shared';
import {
  accountDeletionPendingError,
  HttpError,
  imageIntentNotPendingError,
  invalidRequestError,
  messageNotRetryableError,
  messageAlreadySentError,
  profileRequiredError,
} from '../errors';
import { conversationImagesPrefix, type ImageStore } from '../storage/image-store';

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
  /**
   * Cartão de desambiguação (#152): `content` é o prompt ambíguo, e a tela
   * mostra a pergunta enquanto `intent` é `pending`. Fica fora do contexto.
   */
  kind?: typeof IMAGE_INTENT_KIND;
  intent?: ImageIntentState;
  createdAt: Timestamp;
}

/**
 * Referência à imagem na mensagem. Anexo do usuário (#83): o dado fica em
 * `conversations/{id}/attachments/{attachmentId}`. Imagem gerada (#126,
 * `source: 'generated'`): o dado fica no Storage
 * (`users/{uid}/conversations/{id}/images/{attachmentId}`) e é lido pelo
 * endpoint autenticado.
 */
export interface StoredAttachment {
  id: string;
  mimeType: AcceptedImageType;
  width: number;
  height: number;
  source?: 'generated';
}

/** Imagem já validada, pronta para gravar. */
export interface NewAttachment {
  dataUrl: string;
  mimeType: AcceptedImageType;
  width: number;
  height: number;
}

export function conversationNotFoundError(): HttpError {
  return new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversa não encontrada.');
}

export function conversationRef(db: Firestore, id: string) {
  return db.collection(CONVERSATIONS).doc(id);
}

export function messagesOf(db: Firestore, conversationId: string) {
  return conversationRef(db, conversationId).collection('messages');
}

/**
 * Imagens da conversa (#83), uma por documento (data URL abaixo de 1 MiB).
 * Ficam sob a conversa: apagar a conversa ou a conta (`recursiveDelete`)
 * apaga junto.
 */
export function attachmentsOf(db: Firestore, conversationId: string) {
  return conversationRef(db, conversationId).collection('attachments');
}

/**
 * Confere, na transação que grava conteúdo, que a conta segue ativa: o
 * `requireAiChatUser` não é transacional, e uma requisição que passou dele um
 * instante antes da exclusão (#8) deixaria conversa órfã com conteúdo pessoal.
 */
export async function requireActiveAccount(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<void> {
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

/**
 * Apaga a conversa, as mensagens, os anexos e as imagens geradas dela no
 * Storage (#126). O Storage vai antes: se falhar, a conversa segue visível e
 * apagar de novo conclui.
 */
export async function deleteConversation(
  db: Firestore,
  images: ImageStore,
  uid: string,
  id: string,
): Promise<void> {
  await requireOwnConversation(db, uid, id);
  await images.deletePrefix(conversationImagesPrefix(uid, id));
  await db.recursiveDelete(conversationRef(db, id));
}

/**
 * Mensagens da conversa em ordem, para montar o contexto. O cartão de
 * desambiguação (#152) fica de fora: a escolha grava o prompt como mensagem
 * nova, e o descartado nunca foi respondido.
 */
export async function listMessages(
  db: Firestore,
  conversationId: string,
): Promise<StoredMessage[]> {
  const snapshot = await messagesOf(db, conversationId).orderBy('position').get();
  return snapshot.docs
    .map((doc) => doc.data() as StoredMessage)
    .filter((message) => message.kind !== IMAGE_INTENT_KIND);
}

/**
 * Descrição que pode ser reaproveitada (#152): a falha da imagem aponta a
 * mensagem em `failedImageMessageId` na conversa, e qualquer mensagem nova o
 * apaga. Assim só vale enquanto ela é a última pergunta, e só uma vez.
 */
function retryable(conversation: DocumentSnapshot, messageId: string): boolean {
  return conversation.get(FAILED_IMAGE_FIELD) === messageId;
}

/** Campo da conversa com a descrição cuja imagem falhou (#152). */
export const FAILED_IMAGE_FIELD = 'failedImageMessageId';

/**
 * Conferência antecipada da nova tentativa, antes do classificador e da
 * reserva: a recusa sai sem custo. A que vale contra cliques duplos é a da
 * transação que grava (`appendUserMessage` com `reuse`). O texto mandado
 * precisa ser o da descrição. Devolve a posição dela, para o contexto.
 */
export async function requireRetryable(
  db: Firestore,
  conversationId: string | null,
  messageId: string,
  content: string,
): Promise<number> {
  if (conversationId === null) throw messageNotRetryableError();
  const [conversation, message] = await Promise.all([
    conversationRef(db, conversationId).get(),
    messagesOf(db, conversationId).doc(messageId).get(),
  ]);
  if (!retryable(conversation, messageId) || message.get('role') !== 'user') {
    throw messageNotRetryableError();
  }
  if (message.get('content') !== content.trim()) throw invalidRequestError();
  return message.get('position') as number;
}

/** Escolha feita num cartão de desambiguação (#152). */
export interface IntentChoice {
  id: string;
  choice: 'image' | 'text';
}

/**
 * Na transação que grava uma mensagem (ou um cartão novo): o cartão pendente
 * da conversa vira o escolhido, se esta mensagem é a escolha dele, ou
 * `dismissed`. A escolha de um cartão que não é o pendente (já escolhido,
 * descartado ou de outra conversa) recusa com `409 IMAGE_INTENT_NOT_PENDING`.
 * Devolve o campo a gravar na conversa.
 */
export function resolvePendingIntent(
  tx: Transaction,
  db: Firestore,
  existing: DocumentSnapshot | null,
  chosen: IntentChoice | undefined,
): Record<string, unknown> {
  const pending = existing?.get('pendingIntentId') as string | undefined;
  if (chosen && chosen.id !== pending) throw imageIntentNotPendingError();
  if (!existing || pending === undefined) return {};
  tx.update(messagesOf(db, existing.id).doc(pending), {
    intent: chosen ? chosen.choice : 'dismissed',
  });
  return { pendingIntentId: FieldValue.delete() };
}

/**
 * Passo extra na transação do envio, depois das leituras da conta e da
 * conversa (`existing`; `null` num chat novo) e antes das gravações: pode ler,
 * gravar, recusar (lançando) e devolver campos a mais para a conversa (#126).
 */
export type BeforeAppend = (
  tx: Transaction,
  existing: DocumentSnapshot | null,
) => Promise<Record<string, unknown> | undefined>;

/**
 * Id determinístico de um envio com `idempotencyKey` (#123): o da conversa
 * nova, no chat novo, e o da mensagem do usuário. Inclui o `uid`, para a chave
 * de um usuário nunca apontar o documento de outro.
 */
export function idempotentId(uid: string, idempotencyKey: string): string {
  return createHash('sha256').update(`${uid}:${idempotencyKey}`).digest('hex');
}

/**
 * Onde a mensagem com essa chave fica, se já foi gravada: no chat novo, a
 * existência da conversa basta (ela nasce com a mensagem); na conversa
 * existente, a mensagem do usuário.
 */
function sentMarker(
  db: Firestore,
  uid: string,
  conversationId: string | null,
  idempotencyKey: string,
): { ref: DocumentReference; conversationId: string } {
  const id = idempotentId(uid, idempotencyKey);
  if (conversationId === null) return { ref: conversationRef(db, id), conversationId: id };
  return { ref: messagesOf(db, conversationId).doc(id), conversationId };
}

/**
 * Recusa, antes de verificar, reservar ou chamar o modelo, o reenvio cuja
 * mensagem já foi gravada (#123): nada é gravado nem cobrado de novo. A
 * conferência que vale contra envios concorrentes é a do `appendUserMessage`,
 * na transação que grava; esta só poupa o trabalho. Sem chave (cliente
 * antigo), não há o que conferir.
 */
export async function requireUnsentMessage(
  db: Firestore,
  uid: string,
  conversationId: string | null,
  idempotencyKey: string | undefined,
): Promise<void> {
  if (idempotencyKey === undefined) return;
  const marker = sentMarker(db, uid, conversationId, idempotencyKey);
  if ((await marker.ref.get()).exists) throw messageAlreadySentError(marker.conversationId);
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
 *
 * Com `idempotencyKey` (#123), a conversa nova e a mensagem do usuário têm id
 * derivado da chave, e a transação confere se ele já existe antes de gravar:
 * dois envios com a mesma chave, mesmo concorrentes, gravam uma vez só.
 */
export async function appendUserMessage(
  db: Firestore,
  uid: string,
  conversationId: string | null,
  {
    images = [],
    idempotencyKey,
    intent,
    reuse,
    ...message
  }: {
    content: string;
    requestId: string;
    modelId: string;
    idempotencyKey?: string;
    images?: readonly NewAttachment[];
    /** Esta mensagem é a escolha de um cartão de desambiguação (#152). */
    intent?: IntentChoice;
    /**
     * Nova tentativa (#152): reaproveita esta descrição já gravada em vez de
     * gravar outra; a resposta vai logo depois da resposta com erro.
     */
    reuse?: string;
  },
  now: Date,
  beforeWrite?: BeforeAppend,
): Promise<MessageSlots> {
  const marker =
    idempotencyKey === undefined || reuse !== undefined
      ? null
      : sentMarker(db, uid, conversationId, idempotencyKey);
  const conversation =
    conversationId === null
      ? (marker?.ref ?? db.collection(CONVERSATIONS).doc())
      : conversationRef(db, conversationId);
  const messages = conversation.collection('messages');
  const user =
    reuse !== undefined
      ? messages.doc(reuse)
      : conversationId !== null && marker
        ? marker.ref
        : messages.doc();
  const assistant = messages.doc();
  const at = Timestamp.fromDate(now);
  const attachments = images.map((image) => ({
    ref: attachmentsOf(db, conversation.id).doc(),
    image,
  }));
  return db.runTransaction(async (tx) => {
    await requireActiveAccount(tx, db, uid);
    if (marker && (await tx.get(marker.ref)).exists) {
      throw messageAlreadySentError(marker.conversationId);
    }
    let position = 0;
    let existing: DocumentSnapshot | null = null;
    if (conversationId !== null) {
      existing = await tx.get(conversation);
      if (!existing.exists || existing.get('uid') !== uid) throw conversationNotFoundError();
      position = (existing.get('messageCount') as number | undefined) ?? 0;
    }
    // A escolha e a nova tentativa valem antes do `beforeWrite` (#152): a
    // perdedora de uma corrida recebe o 409 certo, sem tomar a grátis do dia
    // nem cair no caminho pago.
    if (intent && intent.id !== existing?.get('pendingIntentId')) {
      throw imageIntentNotPendingError();
    }
    if (reuse !== undefined && (existing === null || !retryable(existing, reuse))) {
      throw messageNotRetryableError();
    }
    const extra = (await beforeWrite?.(tx, existing)) ?? {};
    // Depois do `beforeWrite`, que ainda lê: daqui em diante só gravações.
    const intentFields = resolvePendingIntent(tx, db, existing, intent);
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
    // Nova tentativa (#152): a descrição fica como está.
    if (reuse === undefined) tx.create(user, stored);

    // A descrição reaproveitada não ocupa posição nova: a resposta vem logo depois.
    const assistantPosition = reuse === undefined ? position + 1 : position;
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
        ...extra,
      });
    } else {
      tx.update(conversation, {
        messageCount: assistantPosition + 1,
        updatedAt: at,
        // Mensagem nova (ou a tentativa): a descrição que falhou deixa de valer.
        [FAILED_IMAGE_FIELD]: FieldValue.delete(),
        ...extra,
        ...intentFields,
      });
    }
    return {
      conversationId: conversation.id,
      userMessageId: user.id,
      assistantMessageId: assistant.id,
      assistantPosition,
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
  /** Outro modelo respondeu no lugar do pedido (#131): a tela avisa. */
  fallback?: ModelFallback;
  /** Imagem gerada (#126), gravada como anexo da resposta. */
  attachments?: StoredAttachment[];
}

/**
 * Grava a resposta na posição reservada. Se a conversa foi apagada durante o
 * stream, não recria nada e devolve `false`. `alsoWrite` roda na mesma
 * transação, antes da gravação, com a conversa lida nela (lê antes de
 * escrever, como pede o Firestore).
 */
export async function saveAssistantMessage(
  db: Firestore,
  conversationId: string,
  slots: MessageSlots,
  message: AssistantMessage,
  now: Date,
  alsoWrite?: (tx: Transaction, conversation: DocumentSnapshot) => Promise<void>,
): Promise<boolean> {
  const conversation = conversationRef(db, conversationId);
  const at = Timestamp.fromDate(now);
  return db.runTransaction(async (tx) => {
    const current = await tx.get(conversation);
    if (!current.exists) return false;
    await alsoWrite?.(tx, current);
    tx.set(messagesOf(db, conversationId).doc(slots.assistantMessageId), {
      role: 'assistant',
      position: slots.assistantPosition,
      createdAt: at,
      ...message,
    });
    tx.update(conversation, { updatedAt: at });
    return true;
  });
}
