import {
  Timestamp,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { FREE_IMAGES_PER_DAY, type PlanId } from '@ai-chat/shared';
import { IMAGE_QUOTAS } from '../account/deletion';
import { saoPauloDate } from '../billing/period';
import { requestAlreadyProcessedError, requestInProgressError } from '../errors';
import {
  appendUserMessage,
  conversationRef,
  FAILED_IMAGE_FIELD,
  saveAssistantMessage,
  type MessageSlots,
  type StoredAttachment,
} from './conversations';

/**
 * Regras da geração de imagem no Free (#126, #151, decisões do dono):
 *
 * - `FREE_IMAGES_PER_DAY` (5) imagens grátis por dia (o produto paga), que
 *   renovam à meia-noite de São Paulo como a franquia diária e não usam os
 *   pontos dela; da 6ª em diante no dia, a imagem é paga, como nos planos
 *   pagos;
 * - sem limite por conversa (a trava de uma por conversa da #126 saiu na #151);
 * - falha ou bloqueio sem imagem entregue não gasta a cota.
 *
 * A contagem e a tomada da cota ficam na mesma transação que grava o pedido
 * (`claimImageRequest`): envios simultâneos não passam do limite (#150). Cada
 * pedido fica `held` durante a geração e vira `used` na entrega, ou é
 * devolvido na falha. Um retido por processo que caiu vence com o mesmo prazo
 * da reserva.
 */

/** Prazo de uma cota retida: o timeout da `api` mais a margem da reserva. */
const HOLD_MS = 900_000 + 120_000;

interface Hold {
  /** `released`: devolvida sem imagem; fica só para recusar o reenvio do mesmo pedido. */
  status: 'held' | 'used' | 'released';
  expiresAt: Timestamp;
  /** Plano no momento do uso (#130). */
  planId: PlanId;
  costNanoUsd?: number | null;
  generationId?: string | null;
}

/**
 * `imageQuotas/{uid}`: as imagens grátis do dia do Free, um pedido por
 * `requestId` em `holds`, só do dia (de São Paulo) em `day`. Só as Functions
 * leem e gravam.
 */
interface Quota {
  day: string | null;
  holds: Record<string, Partial<Hold>>;
}

/** Imagens grátis que restam hoje no Free, de `limit` a 0 (esgotadas). */
export interface DailyFreeRemaining {
  remaining: number;
  limit: number;
}

function quotaRef(db: Firestore, uid: string) {
  return db.collection(IMAGE_QUOTAS).doc(uid);
}

/**
 * Lê a cota. O registro da #126 (um pedido só, no topo do documento) vira um
 * pedido em `holds`: a grátis já usada hoje conta como uma das cinco.
 */
function readQuota(doc: DocumentSnapshot): Quota {
  const data = doc.data();
  if (!data) return { day: null, holds: {} };
  const day = typeof data['day'] === 'string' ? data['day'] : null;
  const holds = data['holds'] as Quota['holds'] | undefined;
  if (holds) return { day, holds };
  const requestId: unknown = data['requestId'];
  if (typeof requestId !== 'string') return { day, holds: {} };
  const legacy = Object.fromEntries(
    Object.entries(data).filter(([field]) => field !== 'requestId' && field !== 'day'),
  );
  return { day, holds: { [requestId]: legacy } };
}

/** Cota ocupada: usada, ou retida por outro pedido ainda no prazo. */
function occupied(hold: Partial<Hold> | undefined, now: Date): boolean {
  if (!hold?.status || hold.status === 'released') return false;
  if (hold.status === 'used') return true;
  return (hold.expiresAt?.toMillis() ?? 0) > now.getTime();
}

/** Pedidos de hoje que ocupam a cota; os de outro dia não contam. */
function holdsToday(quota: Quota, now: Date): Quota['holds'] {
  return quota.day === saoPauloDate(now.getTime()) ? quota.holds : {};
}

function remainingOf(quota: Quota, now: Date): number {
  const taken = Object.values(holdsToday(quota, now)).filter((hold) => occupied(hold, now)).length;
  return Math.max(0, FREE_IMAGES_PER_DAY - taken);
}

/** Imagens grátis do dia (Free) que ainda restam; as retidas no prazo já contam. */
export async function dailyFreeRemaining(
  db: Firestore,
  uid: string,
  now: Date,
): Promise<DailyFreeRemaining> {
  const quota = readQuota(await quotaRef(db, uid).get());
  return { remaining: remainingOf(quota, now), limit: FREE_IMAGES_PER_DAY };
}

/**
 * Reenvio do mesmo `requestId` (#126): a grátis do dia não passa pela reserva,
 * que é o que torna o caminho pago idempotente, então a cota guarda o pedido.
 * Retido no prazo: `409 REQUEST_IN_PROGRESS`; entregue, devolvido ou vencido:
 * `409 REQUEST_ALREADY_PROCESSED`.
 */
function refuseReplay(own: Partial<Hold> | undefined, now: Date): void {
  if (!own) return;
  const inProgress = own.status === 'held' && (own.expiresAt?.toMillis() ?? 0) > now.getTime();
  throw inProgress ? requestInProgressError() : requestAlreadyProcessedError();
}

/** Conferência antecipada do reenvio, antes do classificador e da reserva. */
export async function checkImageReplay(
  db: Firestore,
  { uid, requestId }: { uid: string; requestId: string },
  now: Date,
): Promise<void> {
  refuseReplay(readQuota(await quotaRef(db, uid).get()).holds[requestId], now);
}

/** As imagens grátis do dia acabaram entre a leitura e a transação. */
export class DailyFreeTaken extends Error {
  constructor() {
    super('Imagens grátis do dia esgotadas.');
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
  /** Plano do usuário agora; a grátis do dia o guarda junto do custo (#130). */
  planId: PlanId;
  /** Usa uma das imagens grátis do dia (só no Free). */
  dailyFree: boolean;
  /** "Gerar imagem" no cartão de desambiguação (#152): marcado na mesma transação. */
  intentId?: string;
  /** "Tentar de novo" (#152): reaproveita a descrição gravada da falha. */
  retryOf?: string;
  now: Date;
}

/**
 * Grava a descrição como mensagem do usuário e, na mesma transação, confere e
 * toma uma das imagens grátis do dia (quando pedida). Esgotadas:
 * `DailyFreeTaken`, para o chamador seguir pelo caminho pago.
 */
export async function claimImageRequest(
  db: Firestore,
  input: ImageRequestInput,
): Promise<MessageSlots> {
  const { uid, requestId, planId, now } = input;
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
      ...(input.retryOf === undefined ? {} : { reuse: input.retryOf }),
    },
    now,
    async (tx) => {
      if (planId !== 'free') return undefined;
      const quota = readQuota(await tx.get(quotaRef(db, uid)));
      // Na transação, de novo: dois envios simultâneos do mesmo pedido.
      refuseReplay(quota.holds[requestId], now);
      if (!input.dailyFree) return undefined;
      if (remainingOf(quota, now) === 0) throw new DailyFreeTaken();
      const hold: Hold = {
        status: 'held',
        expiresAt: Timestamp.fromMillis(now.getTime() + HOLD_MS),
        planId,
      };
      // Virada do dia: os pedidos de ontem saem com o dia.
      tx.set(quotaRef(db, uid), {
        day: saoPauloDate(now.getTime()),
        holds: { ...holdsToday(quota, now), [requestId]: hold },
      });
      return undefined;
    },
  );
}

export interface ImageRequestKey {
  uid: string;
  requestId: string;
  modelId: string;
  slots: MessageSlots;
  dailyFree: boolean;
  now: Date;
}

/** Na transação: marca o pedido deste `requestId` na cota como usado ou devolvido. */
async function settleHold(
  db: Firestore,
  tx: Transaction,
  key: Pick<ImageRequestKey, 'uid' | 'requestId' | 'dailyFree'>,
  outcome: 'used' | 'released',
  cost: { costNanoUsd: number | null; generationId: string | null },
): Promise<void> {
  if (!key.dailyFree) return;
  const quota = readQuota(await tx.get(quotaRef(db, key.uid)));
  const own = quota.holds[key.requestId];
  if (!own) return;
  const settled =
    outcome === 'used' ? { ...own, status: outcome, ...cost } : { ...own, status: outcome };
  tx.set(quotaRef(db, key.uid), {
    day: quota.day,
    holds: { ...quota.holds, [key.requestId]: settled },
  });
}

/**
 * Entrega: grava a imagem como anexo da resposta e marca a grátis do dia
 * como usada. Conversa apagada durante a geração: nada é gravado (`false`).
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
    (tx) => settleHold(db, tx, key, 'used', { costNanoUsd, generationId }),
  );
}

/**
 * Falha sem imagem: resposta com erro e a grátis do dia devolvida (nada gasto).
 * A descrição fica à espera de "Responder em texto" ou "Tentar de novo" (#152)
 * só se ainda for a última pergunta da conversa (nada veio depois) e se a
 * pessoa não cancelou antes do `start` (`retryable: false`).
 */
export async function failImageRequest(
  db: Firestore,
  key: ImageRequestKey,
  { retryable = true }: { retryable?: boolean } = {},
): Promise<void> {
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
    async (tx, conversation) => {
      await settleHold(db, tx, key, 'released', { costNanoUsd: null, generationId: null });
      const last = conversation.get('messageCount') === key.slots.assistantPosition + 1;
      if (retryable && last) {
        tx.update(conversationRef(db, key.slots.conversationId), {
          [FAILED_IMAGE_FIELD]: key.slots.userMessageId,
        });
      }
    },
  );
  // Conversa apagada no meio: devolve ainda a grátis do dia.
  if (!saved && key.dailyFree) {
    await db.runTransaction((tx) =>
      settleHold(db, tx, key, 'released', { costNanoUsd: null, generationId: null }),
    );
  }
}
