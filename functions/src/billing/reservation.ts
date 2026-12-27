import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import {
  insufficientBalanceError,
  requestAlreadyProcessedError,
  requestInProgressError,
  tooManyStreamsError,
  planUnavailableError,
} from '../errors';
import {
  writeWallet,
  readWalletInTransaction,
  availableBalance,
  freeQuotaBalance,
  paidBalance,
} from './wallet';
import { nanoUsdToMicropoints } from './conversion';
import { readCurrentConversionRate } from './conversion-rate';
import { applyExpirations } from './expiration';

export type ReservationStatus = 'open' | 'settled' | 'pending_cost' | 'released';

/**
 * `reservations/{uid}_{requestId}`: bloqueio temporário do pior caso. Não é
 * lançamento; o ledger só recebe o consumo real no acerto.
 */
export interface Reservation {
  uid: string;
  requestId: string;
  /**
   * Plano do usuário no momento da operação, copiado para o ledger no acerto
   * (#130). Ausente na reserva anterior ao campo: sem dado, nunca Free suposto.
   */
  planId?: PlanId;
  heldMicropoints: number;
  worstCaseNanoUsd: number;
  /**
   * Custo absorvido pelo produto (tokens da política de sistema, #57): fora
   * do bloqueio e descontado do débito no acerto. Ausente quando zero.
   */
  absorbedNanoUsd?: number;
  /**
   * Modelos reserva mandados à OpenRouter, em ordem (#131), com a parte
   * absorvida no preço de cada um: o acerto usa a do que respondeu. Ausente
   * sem reserva.
   */
  fallbacks?: { model: string; absorbedNanoUsd: number }[];
  conversionRateId: string;
  pointsPerUsd: number;
  status: ReservationStatus;
  generationId: string | null;
  /** O stream entregou texto ao usuário antes do abort (para o estorno). */
  deliveredText: boolean | null;
  /** Estornar no acerto da reconciliação: a imagem gerada não foi entregue (#126). */
  refundOnSettle?: boolean;
  /**
   * Modelo do Free: o acerto pode debitar da cota do Free (bloco 2). Reserva
   * sem o campo (anterior à cota) nunca toca a cota.
   */
  freeQuotaAllowed?: boolean;
  /**
   * Conta Free atendida no nível 1 do limite diário (#132): o acerto só debita
   * saldo pago, nunca a franquia grátis. Ausente fora desse caso.
   */
  paidOnly?: boolean;
  /**
   * Pior caso somado ao gasto global do dia enquanto o custo real não chega
   * (#132); o acerto o troca pelo custo real. Ausente fora de `pending_cost`.
   */
  provisionalSpendNanoUsd?: number;
  attempts: number;
  expiresAt: Timestamp;
}

/** Timeout da `api` (ADR 0001). */
const CHAT_TIMEOUT_MS = 900_000;
/** Margem depois do timeout antes de a reconciliação assumir a reserva. */
const EXPIRATION_MARGIN_MS = 120_000;
/** Respostas simultâneas por usuário (ADR 0001): reservas `open` no prazo. */
export const MAX_OPEN_STREAMS = 2;

/**
 * Instante da reserva: o gasto global (#132) conta no dia em que a mensagem
 * começou, também quando o custo só chega na reconciliação do dia seguinte.
 */
export function reservedAt({ expiresAt }: Pick<Reservation, 'expiresAt'>): Date {
  return new Date(expiresAt.toMillis() - CHAT_TIMEOUT_MS - EXPIRATION_MARGIN_MS);
}

/**
 * Pior caso do que a OpenRouter pode cobrar: a parte do usuário e a absorvida,
 * esta no preço do mais caro entre o modelo pedido e os reserva (#131).
 */
export function worstCaseSpendNanoUsd(
  reservation: Pick<Reservation, 'worstCaseNanoUsd' | 'absorbedNanoUsd' | 'fallbacks'>,
): number {
  const absorbed = (reservation.fallbacks ?? []).map((fallback) => fallback.absorbedNanoUsd);
  return reservation.worstCaseNanoUsd + Math.max(reservation.absorbedNanoUsd ?? 0, ...absorbed);
}

export function reservationRef(db: Firestore, uid: string, requestId: string) {
  return db.doc(`reservations/${uid}_${requestId}`);
}

export async function readReservationInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
  requestId: string,
): Promise<Reservation | null> {
  const doc = await tx.get(reservationRef(db, uid, requestId));
  return doc.exists ? (doc.data() as Reservation) : null;
}

/** Modelo reserva candidato (#131). */
export interface ReservationFallback {
  /** Slug da OpenRouter. */
  model: string;
  /** Pior caso desta mensagem no preço dele, cobrado do usuário. */
  worstCaseNanoUsd: number;
  /** Parte absorvida pelo produto no preço dele. */
  absorbedNanoUsd: number;
}

/** Modelos reserva por envio, além do pedido (#131). */
const MAX_FALLBACKS = 2;

export interface Alternative {
  modelId: string;
  worstCaseNanoUsd: number;
}

export interface ReservationInput {
  uid: string;
  requestId: string;
  /** Plano do usuário agora, mesmo quando valem os modelos do Free (#130). */
  planId: PlanId;
  /** Pior caso do pedido cobrado do usuário (ver `worstCaseNanoUsd`). */
  worstCaseNanoUsd: number;
  /** Custo que o produto absorve; não entra no bloqueio (ver `Reservation`). */
  absorbedNanoUsd?: number;
  /**
   * Candidatos a modelo reserva, em ordem (#131). Entram os `MAX_FALLBACKS`
   * primeiros que cabem no saldo; os outros saem da lista, sem `402`. O
   * bloqueio é o do mais caro entre o pedido e os que entraram.
   */
  fallbacks?: readonly ReservationFallback[];
  /**
   * Modelos liberados no plano, para sugerir os que o saldo cobre. Como
   * função, só é chamada no caminho do `402` (fora da transação).
   */
  alternatives: readonly Alternative[] | (() => Promise<readonly Alternative[]>);
  /**
   * Cota do Free (bloco 2): só modelo do Free (`modelAllowed`) conta o saldo
   * da cota; sem isso, a reserva usa só o saldo pago. O `402` também sugere as
   * `alternatives` do Free que cabem no pago mais a cota.
   */
  freeQuota?: {
    modelAllowed: boolean;
    alternatives: ReservationInput['alternatives'];
    /**
     * `plans/free` ilegível: sem como conceder ou usar a cota. Se o saldo pago
     * não cobrir, `503 PLAN_UNAVAILABLE` (falha fechado), não `402`.
     */
    eligibilityUnknown?: boolean;
  };
  /** Só o saldo pago cobre e paga a mensagem, sem a franquia grátis (#132). */
  paidOnly?: boolean;
  /** Recarga à venda (`BILLING_ENABLED`, #10): o `402` avisa que ela existe. */
  topupAvailable?: boolean;
  now: Date;
}

/**
 * Reserva o pior caso antes de chamar a OpenRouter, em transação sobre a
 * carteira. Reenvio com o mesmo `requestId` lança `409`, sem bloquear nada:
 * `REQUEST_IN_PROGRESS` com a reserva `open` dentro do prazo,
 * `REQUEST_ALREADY_PROCESSED` com ela vencida (`expiresAt`) ou nos demais
 * status.
 * Com `MAX_OPEN_STREAMS` respostas em andamento, lança `429 TOO_MANY_STREAMS`.
 * Sem saldo livre, lança `402 INSUFFICIENT_BALANCE` sem bloquear nada.
 */
/** Saldo livre não cobre o pior caso; as alternativas saem fora da transação. */
class Shortfall extends Error {
  constructor(
    readonly paid: number,
    readonly quota: number,
    readonly pointsPerUsd: number,
  ) {
    super('Saldo livre não cobre o pior caso.');
    this.name = 'Shortfall';
  }
}

async function listOf(alternatives: ReservationInput['alternatives'] | undefined) {
  if (alternatives === undefined) return [];
  return typeof alternatives === 'function' ? await alternatives() : alternatives;
}

/** Modelos do plano que cabem no pago e modelos do Free que cabem no pago mais a cota. */
async function alternativesThatFit(
  input: ReservationInput,
  { paid, quota, pointsPerUsd }: Shortfall,
): Promise<string[]> {
  const candidates = [
    ...(await listOf(input.alternatives)).map((a) => ({ ...a, budget: paid })),
    ...(await listOf(input.freeQuota?.alternatives)).map((a) => ({ ...a, budget: paid + quota })),
  ];
  const fits = new Map<string, number>();
  for (const a of candidates) {
    const micropoints = nanoUsdToMicropoints(a.worstCaseNanoUsd, pointsPerUsd);
    if (micropoints <= a.budget) fits.set(a.modelId, micropoints);
  }
  return [...fits.entries()].sort((a, b) => a[1] - b[1]).map(([modelId]) => modelId);
}

export async function reserve(db: Firestore, input: ReservationInput): Promise<Reservation> {
  try {
    return await reserveInTransaction(db, input);
  } catch (error) {
    if (!(error instanceof Shortfall)) throw error;
    if (input.freeQuota?.eligibilityUnknown === true) throw planUnavailableError();
    const alternativeModels = await alternativesThatFit(input, error);
    throw insufficientBalanceError({
      alternativeModels,
      topupAvailable: input.topupAvailable ?? false,
      ...(input.paidOnly === true ? { paidOnly: true } : {}),
    });
  }
}

async function reserveInTransaction(db: Firestore, input: ReservationInput): Promise<Reservation> {
  const { uid, requestId, now } = input;
  return db.runTransaction(async (tx) => {
    const read = await readWalletInTransaction(tx, db, uid);
    const existing = await readReservationInTransaction(tx, db, uid, requestId);
    const rate = await readCurrentConversionRate(tx, db);
    const open = await tx.get(
      db.collection('reservations').where('uid', '==', uid).where('status', '==', 'open'),
    );
    // Nenhum reenvio do mesmo requestId chama o modelo de novo: aberta pode
    // estar em uso por outra requisição dentro do mesmo bloqueio do pior caso;
    // vencida, a requisição original já não está em andamento.
    if (existing) {
      const inProgress =
        existing.status === 'open' && now.getTime() < existing.expiresAt.toMillis();
      throw inProgress ? requestInProgressError() : requestAlreadyProcessedError();
    }

    const streaming = open.docs.filter(
      (doc) => now.getTime() < (doc.get('expiresAt') as Timestamp).toMillis(),
    ).length;
    if (streaming >= MAX_OPEN_STREAMS) throw tooManyStreamsError();

    // Pacote vencido (#91) sai do saldo livre antes da conta; sem reserva
    // criada, a transação é desfeita e a baixa fica para o próximo passe.
    const wallet = applyExpirations(tx, db, uid, read, now) ?? read;
    const worstCase = nanoUsdToMicropoints(input.worstCaseNanoUsd, rate.pointsPerUsd);
    // A cota do Free só entra para modelo do Free: modelo de fora dele usa só
    // o saldo pago, com ou sem marca e em qualquer dia.
    const paidOnly = input.paidOnly === true;
    const paid = paidOnly ? paidBalance(wallet) : availableBalance(wallet);
    const quota = Math.max(freeQuotaBalance(wallet), 0);
    const freeQuotaAllowed = input.freeQuota?.modelAllowed === true;
    const budget = paid + (freeQuotaAllowed ? quota : 0);
    if (worstCase > budget) {
      throw new Shortfall(paid, quota, rate.pointsPerUsd);
    }
    const fallbacks = (input.fallbacks ?? [])
      .filter((f) => nanoUsdToMicropoints(f.worstCaseNanoUsd, rate.pointsPerUsd) <= budget)
      .slice(0, MAX_FALLBACKS);
    const highestNanoUsd = Math.max(
      input.worstCaseNanoUsd,
      ...fallbacks.map((f) => f.worstCaseNanoUsd),
    );
    const held = nanoUsdToMicropoints(highestNanoUsd, rate.pointsPerUsd);

    const reservation: Reservation = {
      uid,
      requestId,
      planId: input.planId,
      heldMicropoints: held,
      worstCaseNanoUsd: highestNanoUsd,
      ...(input.absorbedNanoUsd ? { absorbedNanoUsd: input.absorbedNanoUsd } : {}),
      ...(fallbacks.length > 0
        ? {
            fallbacks: fallbacks.map(({ model, absorbedNanoUsd }) => ({ model, absorbedNanoUsd })),
          }
        : {}),
      ...rate,
      status: 'open',
      generationId: null,
      deliveredText: null,
      freeQuotaAllowed,
      ...(paidOnly ? { paidOnly } : {}),
      attempts: 0,
      expiresAt: Timestamp.fromMillis(now.getTime() + CHAT_TIMEOUT_MS + EXPIRATION_MARGIN_MS),
    };
    tx.create(reservationRef(db, uid, requestId), {
      ...reservation,
      createdAt: FieldValue.serverTimestamp(),
    });
    writeWallet(tx, db, uid, {
      ...wallet,
      heldMicropoints: wallet.heldMicropoints + held,
    });
    return reservation;
  });
}

/**
 * Data de criação, como gravada, das reservas que aguardam o acerto, em
 * andamento ou à espera da reconciliação: aviso do relatório mensal (#135). A
 * consulta é só por `status` (índice automático), porque são poucas.
 */
export async function unsettledCreationDates(db: Firestore): Promise<unknown[]> {
  const unsettled: ReservationStatus[] = ['open', 'pending_cost'];
  const { docs } = await db
    .collection('reservations')
    .where('status', 'in', unsettled)
    .select('createdAt')
    .get();
  return docs.map((doc): unknown => doc.get('createdAt'));
}
