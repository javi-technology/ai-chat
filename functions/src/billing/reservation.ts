import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  insufficientBalanceError,
  requestAlreadyProcessedError,
  requestInProgressError,
  tooManyStreamsError,
} from '../errors';
import { isFreeQuotaActive } from './free-quota';
import { writeWallet, readWalletInTransaction, availableBalance } from './wallet';
import { nanoUsdToMicropoints } from './conversion';
import { readCurrentConversionRate } from './conversion-rate';

export type ReservationStatus = 'open' | 'settled' | 'pending_cost' | 'released';

/**
 * `reservations/{uid}_{requestId}`: bloqueio temporário do pior caso. Não é
 * lançamento; o ledger só recebe o consumo real no acerto.
 */
export interface Reservation {
  uid: string;
  requestId: string;
  heldMicropoints: number;
  worstCaseNanoUsd: number;
  conversionRateId: string;
  pointsPerUsd: number;
  status: ReservationStatus;
  generationId: string | null;
  /** O stream entregou texto ao usuário antes do abort (para o estorno). */
  deliveredText: boolean | null;
  attempts: number;
  expiresAt: Timestamp;
}

/** Timeout da `chatApi` (ADR 0001). */
const CHAT_TIMEOUT_MS = 900_000;
/** Margem depois do timeout antes de a reconciliação assumir a reserva. */
const EXPIRATION_MARGIN_MS = 120_000;
/** Respostas simultâneas por usuário (ADR 0001): reservas `open` no prazo. */
export const MAX_OPEN_STREAMS = 2;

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

export interface Alternative {
  modelId: string;
  worstCaseNanoUsd: number;
}

export interface ReservationInput {
  uid: string;
  requestId: string;
  /** Pior caso do pedido (ver `worstCaseNanoUsd`). */
  worstCaseNanoUsd: number;
  /**
   * Modelos liberados no plano, para sugerir os que o saldo cobre. Como
   * função, só é chamada no caminho do `402` (fora da transação).
   */
  alternatives: readonly Alternative[] | (() => Promise<readonly Alternative[]>);
  /**
   * Cota do Free do dia (bloco 2): com a carteira marcada em `periodId`, só
   * modelos do Free (`modelAllowed`) reservam, e o `402` sugere as
   * `alternatives` do Free.
   */
  freeQuota?: {
    periodId: string;
    modelAllowed: boolean;
    alternatives: ReservationInput['alternatives'];
  };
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
    readonly available: number,
    readonly pointsPerUsd: number,
    readonly onFreeQuota: boolean,
  ) {
    super('Saldo livre não cobre o pior caso.');
    this.name = 'Shortfall';
  }
}

async function alternativesThatFit(
  alternatives: ReservationInput['alternatives'],
  { available, pointsPerUsd }: Shortfall,
): Promise<string[]> {
  const list = typeof alternatives === 'function' ? await alternatives() : alternatives;
  return list
    .map((a) => ({ ...a, micropoints: nanoUsdToMicropoints(a.worstCaseNanoUsd, pointsPerUsd) }))
    .filter((a) => a.micropoints <= available)
    .sort((a, b) => a.micropoints - b.micropoints)
    .map((a) => a.modelId);
}

export async function reserve(db: Firestore, input: ReservationInput): Promise<Reservation> {
  try {
    return await reserveInTransaction(db, input);
  } catch (error) {
    if (!(error instanceof Shortfall)) throw error;
    const alternatives =
      error.onFreeQuota && input.freeQuota ? input.freeQuota.alternatives : input.alternatives;
    const alternativeModels = await alternativesThatFit(alternatives, error);
    // Recarga só existe depois do gateway (#10).
    throw insufficientBalanceError({ alternativeModels, topupAvailable: false });
  }
}

async function reserveInTransaction(db: Firestore, input: ReservationInput): Promise<Reservation> {
  const { uid, requestId, now } = input;
  return db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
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

    const worstCase = nanoUsdToMicropoints(input.worstCaseNanoUsd, rate.pointsPerUsd);
    const available = availableBalance(wallet);
    const onFreeQuota =
      input.freeQuota !== undefined && isFreeQuotaActive(wallet, input.freeQuota.periodId);
    // Na cota do Free, modelo de fora do Free não paga: nunca troca sem avisar.
    if (onFreeQuota && input.freeQuota?.modelAllowed === false) {
      throw new Shortfall(available, rate.pointsPerUsd, true);
    }
    if (worstCase > available) throw new Shortfall(available, rate.pointsPerUsd, onFreeQuota);

    const reservation: Reservation = {
      uid,
      requestId,
      heldMicropoints: worstCase,
      worstCaseNanoUsd: input.worstCaseNanoUsd,
      ...rate,
      status: 'open',
      generationId: null,
      deliveredText: null,
      attempts: 0,
      expiresAt: Timestamp.fromMillis(now.getTime() + CHAT_TIMEOUT_MS + EXPIRATION_MARGIN_MS),
    };
    tx.create(reservationRef(db, uid, requestId), {
      ...reservation,
      createdAt: FieldValue.serverTimestamp(),
    });
    writeWallet(tx, db, uid, {
      ...wallet,
      heldMicropoints: wallet.heldMicropoints + worstCase,
    });
    return reservation;
  });
}
