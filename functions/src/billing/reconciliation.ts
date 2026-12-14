import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { GenerationResult } from '../openrouter/generation';
import { settle } from './settlement';
import { writeWallet, readWalletInTransaction } from './wallet';
import { readReservationInTransaction, reservationRef, type Reservation } from './reservation';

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
 */
export async function markPendingCost(
  db: Firestore,
  input: ReservationKey & { generationId: string; deliveredText: boolean },
): Promise<void> {
  const { uid, requestId } = input;
  await db.runTransaction(async (tx) => {
    const reservation = await readReservationInTransaction(tx, db, uid, requestId);
    if (!reservation) throw reservationNotFound();
    if (reservation.status !== 'open') return;
    tx.update(reservationRef(db, uid, requestId), {
      status: 'pending_cost',
      generationId: input.generationId,
      deliveredText: input.deliveredText,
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

/** Devolve o bloqueio de uma reserva sem custo (a chamada nem gerou nada). */
export async function releaseReservation(
  db: Firestore,
  { uid, requestId }: ReservationKey,
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const reservation = await readReservationInTransaction(tx, db, uid, requestId);
    if (!reservation) throw reservationNotFound();
    if (reservation.status !== 'open' && reservation.status !== 'pending_cost') return;
    writeWallet(tx, db, uid, {
      ...wallet,
      heldMicropoints: wallet.heldMicropoints - reservation.heldMicropoints,
    });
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
 * rodadas sobrepostas não perdem nem repetem a contagem, e reserva que outra
 * rodada já acertou não ganha tentativa. Devolve `null` nesse caso.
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
  { lookup, maxAttempts }: ReconciliationOptions,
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
 * Executada pela `reconcileReservations` agendada: acerta as reservas
 * `pending_cost` pelo custo real e trata as `open` vencidas (instância
 * caiu no meio). Ausência de custo nunca vira cobrança zero.
 *
 * O lote sai ordenado por `attempts` (menos tentadas primeiro). Toda reserva
 * processada e não resolvida ganha uma tentativa, inclusive quando a consulta
 * falha, e desce na fila: 100 ou mais reservas presas não bloqueiam as
 * outras, que entram no máximo na rodada seguinte (#79).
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

  for (const doc of [...pending.docs, ...expired.docs]) {
    const reservation = doc.data() as Reservation;
    try {
      if (reservation.generationId === null) {
        await releaseReservation(db, reservation);
      } else {
        await reconcileOne(db, reservation, reservation.generationId, options);
      }
    } catch {
      logger.error('billing.reconciliation_failed', { requestId: reservation.requestId });
      await countAttempt(db, reservation).catch(() => null);
    }
  }
}
