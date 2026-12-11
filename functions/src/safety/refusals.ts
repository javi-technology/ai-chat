import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { tooManyRefusalsError } from '../errors';
import { safetyDay } from './day';

/**
 * Contador de recusas e falhas da verificação (#57), checado antes de cada
 * classificação paga: 5 em 10 minutos (janela móvel) ou 20 no dia de
 * Brasília. Recusa, falha técnica e cancelamento contam igual (decisão do
 * dono), para que não virem tentativas ilimitadas pagas pelo produto.
 *
 * Contra concorrência, a classificação conta como recusa desde o início
 * (numa transação) e só é descontada se terminar aprovada: chamadas
 * simultâneas não passam do limite. A janela móvel guarda, no mesmo
 * documento, os horários das vagas dos últimos 10 minutos (no máximo 5).
 */
const SHORT_LIMIT = 5;
const SHORT_WINDOW_MS = 10 * 60_000;
const DAILY_LIMIT = 20;

export interface RefusalSlot {
  /** Horário (ms) da vaga na janela móvel. */
  at: number;
  /** Dia (Brasília) em que a vaga foi de fato contada, para a devolução. */
  day: string;
}

export type ClassificationOutcome = 'allowed' | 'refused' | 'failed';

function counterRef(db: Firestore, uid: string) {
  return db.doc(`safetyRefusals/${uid}`);
}

/** Horários das vagas ainda dentro da janela; uma vaga sai exatamente 10 min depois. */
function inWindow(recent: unknown, time: number): number[] {
  if (!Array.isArray(recent)) return [];
  return recent
    .filter((at): at is number => typeof at === 'number' && time - at < SHORT_WINDOW_MS)
    .sort((a, b) => a - b);
}

/** Começa uma classificação paga; com o contador cheio, `429 TOO_MANY_REFUSALS`. */
export async function beginPaidClassification(
  db: Firestore,
  uid: string,
  now: Date,
): Promise<RefusalSlot> {
  const time = now.getTime();
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(counterRef(db, uid));
    // O dia do documento nunca recua: admissão atrasada de um dia anterior
    // conta no dia já gravado (lado conservador), sem zerar a contagem dele.
    const savedDay = doc.get('day') as string | undefined;
    let day = safetyDay(now);
    while (savedDay !== undefined && day.key < savedDay) day = safetyDay(day.resetsAt);
    const recent = inWindow(doc.get('recent'), time);
    const dayCount = savedDay === day.key ? (doc.get('dayCount') as number) : 0;
    if (dayCount >= DAILY_LIMIT) {
      throw tooManyRefusalsError(Math.max(1, Math.ceil((day.resetsAt.getTime() - time) / 1000)));
    }
    const oldest = recent[0];
    if (recent.length >= SHORT_LIMIT && oldest !== undefined) {
      throw tooManyRefusalsError(Math.ceil((oldest + SHORT_WINDOW_MS - time) / 1000));
    }
    const nextRecent = [...recent, time].sort((a, b) => a - b).slice(-SHORT_LIMIT);
    const saved = doc.get('expiresAt') as Timestamp | undefined;
    tx.set(counterRef(db, uid), {
      recent: nextRecent,
      day: day.key,
      dayCount: dayCount + 1,
      // O TTL não pode apagar o documento antes do fim do dia nem da janela
      // móvel da vaga mais recente da lista, e nunca recua (transação
      // atrasada com horário mais antigo).
      expiresAt: Timestamp.fromMillis(
        Math.max(
          day.resetsAt.getTime(),
          Math.max(...nextRecent) + SHORT_WINDOW_MS,
          saved?.toMillis() ?? 0,
        ),
      ),
    });
    return { at: time, day: day.key };
  });
}

/** Fecha a classificação: aprovada devolve a própria vaga (janela e dia). */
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
    const recent = Array.isArray(doc.get('recent')) ? (doc.get('recent') as number[]) : [];
    const index = recent.indexOf(slot.at);
    if (index >= 0) update['recent'] = recent.filter((_, i) => i !== index);
    if (doc.get('day') === slot.day) update['dayCount'] = FieldValue.increment(-1);
    if (Object.keys(update).length > 0) tx.update(counterRef(db, uid), update);
  });
}
