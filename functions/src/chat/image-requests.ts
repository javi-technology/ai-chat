import {
  FieldValue,
  Timestamp,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { IMAGE_QUOTAS } from '../account/deletion';
import { saoPauloDate } from '../billing/period';
import {
  imageLimitPerConversationError,
  requestAlreadyProcessedError,
  requestInProgressError,
} from '../errors';
import {
  appendUserMessage,
  conversationRef,
  saveAssistantMessage,
  type MessageSlots,
  type StoredAttachment,
} from './conversations';

/**
 * Regras da geração de imagem no Free (#126, decisões do dono):
 *
 * - 1 imagem grátis por dia (o produto paga), que renova à meia-noite de São
 *   Paulo como a franquia diária e não usa os pontos dela;
 * - 1 imagem por conversa, paga ou grátis;
 * - falha ou bloqueio sem imagem entregue não gasta nenhuma das duas.
 *
 * As duas cotas são conferidas e tomadas na mesma transação que grava o
 * pedido (`claimImageRequest`): dois envios simultâneos não estouram. Ficam
 * `held` durante a geração e viram `used` na entrega, ou são devolvidas na
 * falha. Uma retida por processo que caiu vence com o mesmo prazo da reserva.
 */

/** Prazo de uma cota retida: o timeout da `api` mais a margem da reserva. */
const HOLD_MS = 900_000 + 120_000;

export type DailyFreeState = 'available' | 'used';

interface Hold {
  requestId: string;
  /** `released`: devolvida sem imagem; fica só para recusar o reenvio do mesmo pedido. */
  status: 'held' | 'used' | 'released';
  expiresAt: Timestamp;
}

/** `imageQuotas/{uid}`: a imagem grátis do dia do Free. Só as Functions leem e gravam. */
function quotaRef(db: Firestore, uid: string) {
  return db.collection(IMAGE_QUOTAS).doc(uid);
}

/** Cota ocupada: usada, ou retida por outro pedido ainda no prazo. */
function occupied(hold: Partial<Hold> | undefined, now: Date): boolean {
  if (!hold?.status || hold.status === 'released') return false;
  if (hold.status === 'used') return true;
  return (hold.expiresAt?.toMillis() ?? 0) > now.getTime();
}

function dailyOccupied(doc: DocumentSnapshot, now: Date): boolean {
  if (!doc.exists || doc.get('day') !== saoPauloDate(now.getTime())) return false;
  return occupied(doc.data(), now);
}

function slotOf(conversation: DocumentSnapshot | null): Partial<Hold> | undefined {
  return conversation?.get('imageSlot') as Partial<Hold> | undefined;
}

/** Imagem grátis do dia (Free): disponível ou já usada (ou em uso) hoje. */
export async function dailyFreeState(
  db: Firestore,
  uid: string,
  now: Date,
): Promise<DailyFreeState> {
  return dailyOccupied(await quotaRef(db, uid).get(), now) ? 'used' : 'available';
}

/**
 * Conferência antecipada do limite por conversa, antes do classificador e da
 * reserva: a recusa sai sem custo. A transação confere de novo.
 */
export async function checkConversationSlot(
  db: Firestore,
  conversationId: string,
  now: Date,
): Promise<void> {
  const conversation = await conversationRef(db, conversationId).get();
  if (occupied(slotOf(conversation), now)) throw imageLimitPerConversationError();
}

/**
 * Reenvio do mesmo `requestId` (#126): a grátis do dia não passa pela reserva,
 * que é o que torna o caminho pago idempotente, então a cota do dia e a vaga da
 * conversa guardam o pedido. Retido no prazo: `409 REQUEST_IN_PROGRESS`;
 * entregue, devolvido ou vencido: `409 REQUEST_ALREADY_PROCESSED`.
 */
function refuseReplay(holds: (Partial<Hold> | undefined)[], requestId: string, now: Date): void {
  const own = holds.find((hold) => hold?.requestId === requestId);
  if (!own) return;
  const inProgress = own.status === 'held' && (own.expiresAt?.toMillis() ?? 0) > now.getTime();
  throw inProgress ? requestInProgressError() : requestAlreadyProcessedError();
}

/** Conferência antecipada do reenvio, antes do classificador e da reserva. */
export async function checkImageReplay(
  db: Firestore,
  {
    uid,
    conversationId,
    requestId,
  }: { uid: string; conversationId: string | null; requestId: string },
  now: Date,
): Promise<void> {
  const [quota, conversation] = await Promise.all([
    quotaRef(db, uid).get(),
    conversationId === null ? null : conversationRef(db, conversationId).get(),
  ]);
  refuseReplay([quota.data(), slotOf(conversation)], requestId, now);
}

/** A imagem grátis do dia foi tomada por outro pedido entre a leitura e a transação. */
export class DailyFreeTaken extends Error {
  constructor() {
    super('Imagem grátis do dia já tomada.');
    this.name = 'DailyFreeTaken';
  }
}

export interface ImageRequestInput {
  uid: string;
  /** `null`: chat novo, a conversa nasce nesta transação. */
  conversationId: string | null;
  requestId: string;
  prompt: string;
  modelId: string;
  /**
   * Plano do usuário agora. No Free vale o limite de uma imagem por conversa, e
   * a grátis do dia o guarda junto do custo (#130).
   */
  planId: PlanId;
  /** Usa a imagem grátis do dia (só no Free). */
  dailyFree: boolean;
  /** "Gerar imagem" no cartão de desambiguação (#152): marcado na mesma transação. */
  intentId?: string;
  now: Date;
}

/**
 * Grava a descrição como mensagem do usuário e toma, na mesma transação, a
 * vaga da conversa (Free) e a imagem grátis do dia (quando pedida). Conversa
 * com a vaga ocupada: `409 IMAGE_LIMIT_PER_CONVERSATION`. Grátis do dia já
 * tomada: `DailyFreeTaken`, para o chamador seguir pelo caminho pago.
 */
export async function claimImageRequest(
  db: Firestore,
  input: ImageRequestInput,
): Promise<MessageSlots> {
  const { uid, requestId, planId, now } = input;
  const freePlan = planId === 'free';
  const hold: Hold = {
    requestId,
    status: 'held',
    expiresAt: Timestamp.fromMillis(now.getTime() + HOLD_MS),
  };
  return appendUserMessage(
    db,
    uid,
    input.conversationId,
    {
      content: input.prompt,
      requestId,
      modelId: input.modelId,
      ...(input.intentId === undefined
        ? {}
        : { intent: { id: input.intentId, choice: 'image' as const } }),
    },
    now,
    async (tx, existing) => {
      const quota = freePlan ? await tx.get(quotaRef(db, uid)) : null;
      // Na transação, de novo: dois envios simultâneos do mesmo pedido.
      refuseReplay([quota?.data(), slotOf(existing)], requestId, now);
      if (freePlan && occupied(slotOf(existing), now)) {
        throw imageLimitPerConversationError();
      }
      if (input.dailyFree && quota && dailyOccupied(quota, now)) throw new DailyFreeTaken();
      if (input.dailyFree)
        tx.set(quotaRef(db, uid), { ...hold, planId, day: saoPauloDate(now.getTime()) });
      return freePlan ? { imageSlot: hold } : undefined;
    },
  );
}

export interface ImageRequestKey {
  uid: string;
  requestId: string;
  modelId: string;
  slots: MessageSlots;
  freePlan: boolean;
  dailyFree: boolean;
  now: Date;
}

/** Na transação da resposta: marca como usadas as cotas que este pedido reteve. */
async function settleHolds(
  db: Firestore,
  tx: Transaction,
  key: ImageRequestKey,
  outcome: 'used' | 'released',
  cost: { costNanoUsd: number | null; generationId: string | null },
): Promise<void> {
  const conversation = conversationRef(db, key.slots.conversationId);
  const quota = key.dailyFree ? await tx.get(quotaRef(db, key.uid)) : null;
  const slot = slotOf(await tx.get(conversation));
  if (key.freePlan && slot?.requestId === key.requestId) {
    tx.update(conversation, {
      imageSlot: outcome === 'used' ? { ...slot, status: 'used' } : FieldValue.delete(),
    });
  }
  if (quota?.exists && quota.get('requestId') === key.requestId) {
    tx.update(quota.ref, outcome === 'used' ? { status: 'used', ...cost } : { status: 'released' });
  }
}

/**
 * Entrega: grava a imagem como anexo da resposta e marca as cotas como
 * usadas. Conversa apagada durante a geração: nada é gravado (`false`).
 */
export async function completeImageRequest(
  db: Firestore,
  key: ImageRequestKey,
  {
    attachment,
    servedModel,
    costNanoUsd,
    generationId,
  }: {
    attachment: StoredAttachment;
    servedModel: string | null;
    costNanoUsd: number | null;
    generationId: string | null;
  },
): Promise<boolean> {
  return saveAssistantMessage(
    db,
    key.slots.conversationId,
    key.slots,
    {
      content: '',
      status: 'complete',
      requestId: key.requestId,
      modelId: key.modelId,
      servedModel,
      attachments: [attachment],
    },
    key.now,
    (tx) => settleHolds(db, tx, key, 'used', { costNanoUsd, generationId }),
  );
}

/** Falha sem imagem: resposta com erro e as cotas devolvidas (nada gasto). */
export async function failImageRequest(db: Firestore, key: ImageRequestKey): Promise<void> {
  const saved = await saveAssistantMessage(
    db,
    key.slots.conversationId,
    key.slots,
    {
      content: '',
      status: 'error',
      requestId: key.requestId,
      modelId: key.modelId,
      servedModel: null,
    },
    key.now,
    (tx) => settleHolds(db, tx, key, 'released', { costNanoUsd: null, generationId: null }),
  );
  // Conversa apagada no meio: devolve ainda a grátis do dia.
  if (!saved && key.dailyFree) {
    await db.runTransaction(async (tx) => {
      const quota = await tx.get(quotaRef(db, key.uid));
      if (quota.exists && quota.get('requestId') === key.requestId) {
        tx.update(quota.ref, { status: 'released' });
      }
    });
  }
}
