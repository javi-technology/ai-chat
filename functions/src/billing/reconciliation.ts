import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { GenerationResult } from '../openrouter/generation';
import { settle } from './settlement';
import { applyExpirations } from './expiration';
import { writeWallet, readWalletInTransaction, type Wallet } from './wallet';
import { addSpend } from '../spend/counter';
import {
  readReservationInTransaction,
  reservationRef,
  reservedAt,
  worstCaseSpendNanoUsd,
  type Reservation,
} from './reservation';

interface ReservationKey {
  uid: string;
  requestId: string;
}

function reservationNotFound(): Error {
  return new Error('Reserva não encontrada.');
}

/**
 * Abort ou desconexão: o stream não trouxe `usage`. A reserva fica
 * `pending_cost` com o `generationId` para a reconciliação acertar pelo
 * `GET /generation`; não se acerta na requisição (a CPU pode ser estrangulada).
 * Até lá, o pior caso entra no gasto global do dia (#132).
 */
export async function markPendingCost(
  db: Firestore,
  input: ReservationKey & {
    generationId: string;
    deliveredText: boolean;
    /** A imagem gerada não foi entregue: o acerto estorna o consumo (#126). */
    refund?: boolean;
  },
): Promise<void> {
  const { uid, requestId } = input;
  await db.runTransaction(async (tx) => {
    const reservation = await readReservationInTransaction(tx, db, uid, requestId);
    if (!reservation) throw reservationNotFound();
    if (reservation.status !== 'open') return;
    const provisionalSpendNanoUsd = worstCaseSpendNanoUsd(reservation);
    addSpend(tx, db, reservedAt(reservation), provisionalSpendNanoUsd);
    tx.update(reservationRef(db, uid, requestId), {
      status: 'pending_cost',
      provisionalSpendNanoUsd,
      generationId: input.generationId,
      deliveredText: input.deliveredText,
      ...(input.refund ? { refundOnSettle: true } : {}),
    });
  });
}

/**
 * Guarda o `generationId` na reserva aberta assim que o stream o informa:
 * se o processo cair no meio, a reconciliação acha a geração e cobra o
 * custo real em vez de liberar a reserva.
 */
export async function recordGenerationId(
  db: Firestore,
  input: ReservationKey & { generationId: string },
): Promise<void> {
  const { uid, requestId } = input;
  await db.runTransaction(async (tx) => {
    const reservation = await readReservationInTransaction(tx, db, uid, requestId);
    if (!reservation) throw reservationNotFound();
    if (reservation.status !== 'open') return;
    tx.update(reservationRef(db, uid, requestId), { generationId: input.generationId });
  });
}

/**
 * Devolve o bloqueio de uma reserva sem custo (a chamada nem gerou nada). O
 * saldo que o bloqueio retinha em pacote vencido recebe a baixa (#91).
 *
 * `unknownCost`: o usuário não paga, mas a OpenRouter pode ter cobrado e não há
 * como consultar; o pior caso fica no gasto global do dia (#132).
 */
export async function releaseReservation(
  db: Firestore,
  {
    uid,
    requestId,
    unknownCost = false,
    now = new Date(),
  }: ReservationKey & { unknownCost?: boolean; now?: Date },
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const reservation = await readReservationInTransaction(tx, db, uid, requestId);
    if (!reservation) throw reservationNotFound();
    if (reservation.status !== 'open' && reservation.status !== 'pending_cost') return;
    const released: Wallet = {
      ...wallet,
      heldMicropoints: wallet.heldMicropoints - reservation.heldMicropoints,
    };
    writeWallet(tx, db, uid, applyExpirations(tx, db, uid, released, now) ?? released);
    const spend = unknownCost ? worstCaseSpendNanoUsd(reservation) : 0;
    const provisional = reservation.provisionalSpendNanoUsd ?? 0;
    addSpend(tx, db, reservedAt(reservation), spend - provisional);
    tx.update(reservationRef(db, uid, requestId), {
      status: 'released',
      releasedAt: FieldValue.serverTimestamp(),
    });
  });
}

export interface ReconciliationOptions {
  now: Date;
  lookup: (generationId: string) => Promise<GenerationResult>;
  /** Tentativas sem custo antes do alerta; a reserva segue bloqueada. */
  maxAttempts: number;
}

const BATCH_SIZE = 100;

/**
 * Soma uma tentativa à reserva ainda pendente. Relê a reserva na transação:
 * rodadas sobrepostas não perdem incremento, e reserva que outra rodada já
 * acertou ou liberou não ganha tentativa (devolve `null`). A transação não
 * impede que duas rodadas sobrepostas contem, cada uma, uma tentativa pela
 * mesma reserva; por isso a função agendada roda com `maxInstances: 1`.
 */
async function countAttempt(
  db: Firestore,
  { uid, requestId }: ReservationKey,
): Promise<number | null> {
  return db.runTransaction(async (tx) => {
    const current = await readReservationInTransaction(tx, db, uid, requestId);
    if (current?.status !== 'pending_cost' && current?.status !== 'open') return null;
    tx.update(reservationRef(db, uid, requestId), { attempts: current.attempts + 1 });
    return current.attempts + 1;
  });
}

async function reconcileOne(
  db: Firestore,
  reservation: Reservation,
  generationId: string,
  { lookup, maxAttempts, now }: ReconciliationOptions,
): Promise<void> {
  const { uid, requestId } = reservation;
  const result = await lookup(generationId);
  if (result.kind === 'cost') {
    await settle(db, {
      uid,
      requestId,
      costNanoUsd: result.costNanoUsd,
      model: result.model,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      finishReason: result.finishReason,
      // Sem registro do que foi entregue, não se presume resposta vazia.
      deliveredText: reservation.deliveredText ?? true,
      refund: reservation.refundOnSettle === true,
      now,
    });
    return;
  }
  const attempts = await countAttempt(db, reservation);
  if (attempts !== null && attempts >= maxAttempts) {
    logger.error('billing.reconciliation_without_cost', {
      requestId,
      generationId,
      attempts,
    });
  }
}

/**
 * Consultas simultâneas ao `/generation` por lote (pendentes e abertas
 * vencidas): no máximo 2 × 5 = 10 ao mesmo tempo. Com ~600 ms por consulta,
 * 100 reservas de um lote cabem em ~12 s, bem dentro dos 60 s da função
 * agendada, e o ritmo (~16 consultas/s no pior caso) fica longe do rate limit
 * da OpenRouter, que é por chave e também atende o chat. Pool maior pouco
 * ganha e aumenta a disputa de transações na carteira do mesmo usuário.
 */
export const LOOKUP_CONCURRENCY = 5;

/** Roda `fn` em cada item com no máximo `limit` execuções ao mesmo tempo. */
async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) {
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Acerta, libera ou conta a tentativa de uma reserva; nunca lança. */
async function reconcileSafely(
  db: Firestore,
  reservation: Reservation,
  options: ReconciliationOptions,
): Promise<void> {
  try {
    if (reservation.generationId === null) {
      await releaseReservation(db, { ...reservation, now: options.now });
    } else {
      await reconcileOne(db, reservation, reservation.generationId, options);
    }
  } catch {
    logger.error('billing.reconciliation_failed', { requestId: reservation.requestId });
    await countAttempt(db, reservation).catch(() => null);
  }
}

/**
 * Executada pela `reconcileReservations` agendada: acerta as reservas
 * `pending_cost` pelo custo real e trata as `open` vencidas (instância
 * caiu no meio). Ausência de custo nunca vira cobrança zero.
 *
 * O lote sai ordenado por `attempts` (menos tentadas primeiro). Toda reserva
 * processada e não resolvida ganha uma tentativa, inclusive quando a consulta
 * falha, e desce na fila: 100 ou mais reservas presas não bloqueiam as
 * outras, que entram no máximo na rodada seguinte (#79).
 *
 * Os três grupos andam em paralelo, cada um com seu pool: pendentes e
 * abertas vencidas com `generationId` (consultam a OpenRouter) e abertas
 * vencidas sem `generationId` (só o Firestore). Consulta lenta ou pendurada
 * de um grupo não segura os outros.
 */
export async function reconcileReservations(
  db: Firestore,
  options: ReconciliationOptions,
): Promise<void> {
  const reservations = db.collection('reservations');
  const [pending, expired] = await Promise.all([
    reservations.where('status', '==', 'pending_cost').orderBy('attempts').limit(BATCH_SIZE).get(),
    reservations
      .where('status', '==', 'open')
      .where('expiresAt', '<=', Timestamp.fromDate(options.now))
      .orderBy('attempts')
      .limit(BATCH_SIZE)
      .get(),
  ]);
  const toReservations = (docs: { data: () => unknown }[]) =>
    docs.map((doc) => doc.data() as Reservation);
  const expiredReservations = toReservations(expired.docs);
  const groups = [
    toReservations(pending.docs),
    expiredReservations.filter((r) => r.generationId !== null),
    expiredReservations.filter((r) => r.generationId === null),
  ];

  await Promise.all(
    groups.map((group) =>
      forEachLimited(group, LOOKUP_CONCURRENCY, (reservation) =>
        reconcileSafely(db, reservation, options),
      ),
    ),
  );
}
