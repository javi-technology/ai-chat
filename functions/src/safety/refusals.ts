import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { tooManyRefusalsError } from '../errors';
import { safetyDay } from './day';

/**
 * Contador de recusas e falhas da verificação (#57), checado antes de cada
 * classificação paga: 5 em 10 minutos ou 20 no dia de Brasília. Recusa e
 * falha técnica contam igual, para que não virem tentativas ilimitadas pagas
 * pelo produto.
 *
 * Contra concorrência, a classificação conta como recusa desde o início
 * (numa transação) e só é descontada se terminar aprovada: chamadas
 * simultâneas não passam do limite.
 */
const SHORT_LIMIT = 5;
const SHORT_WINDOW_MS = 10 * 60_000;
const DAILY_LIMIT = 20;

export interface RefusalSlot {
  shortStart: number;
  day: string;
}

export type ClassificationOutcome = 'allowed' | 'refused' | 'failed';

function counterRef(db: Firestore, uid: string) {
  return db.doc(`safetyRefusals/${uid}`);
}

/** Começa uma classificação paga; com o contador cheio, `429 TOO_MANY_REFUSALS`. */
export async function beginPaidClassification(
  db: Firestore,
  uid: string,
  now: Date,
): Promise<RefusalSlot> {
  const time = now.getTime();
  const shortStart = Math.floor(time / SHORT_WINDOW_MS) * SHORT_WINDOW_MS;
  const day = safetyDay(now);
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(counterRef(db, uid));
    const shortCount = doc.get('shortStart') === shortStart ? (doc.get('shortCount') as number) : 0;
    const dayCount = doc.get('day') === day.key ? (doc.get('dayCount') as number) : 0;
    if (dayCount >= DAILY_LIMIT) throw tooManyRefusalsError(day.secondsUntilReset);
    if (shortCount >= SHORT_LIMIT) {
      throw tooManyRefusalsError(Math.ceil((shortStart + SHORT_WINDOW_MS - time) / 1000));
    }
    tx.set(counterRef(db, uid), {
      shortStart,
      shortCount: shortCount + 1,
      day: day.key,
      dayCount: dayCount + 1,
      expiresAt: Timestamp.fromDate(day.resetsAt),
    });
    return { shortStart, day: day.key };
  });
}

/** Fecha a classificação: aprovada desconta das janelas em que ela entrou. */
export async function finishPaidClassification(
  db: Firestore,
  uid: string,
  slot: RefusalSlot,
  outcome: ClassificationOutcome,
): Promise<void> {
  if (outcome !== 'allowed') return;
  await db.runTransaction(async (tx) => {
    const doc = await tx.get(counterRef(db, uid));
    if (!doc.exists) return;
    const update: Record<string, unknown> = {};
    if (doc.get('shortStart') === slot.shortStart) update['shortCount'] = FieldValue.increment(-1);
    if (doc.get('day') === slot.day) update['dayCount'] = FieldValue.increment(-1);
    if (Object.keys(update).length > 0) tx.update(counterRef(db, uid), update);
  });
}
