import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { safetyDay } from '../safety/day';

/**
 * Gasto global do dia na chave principal da OpenRouter (#132), em nano-USD.
 * Fica em `globalSpend/{dia}_{parte}`: cada soma vai a uma parte sorteada, para
 * acertos simultâneos de usuários diferentes não disputarem um documento só.
 * O classificador tem chave e teto próprios (`safety/budget.ts`) e não entra.
 */
const SPEND_SHARDS = 10;

/** Por quanto tempo os contadores ficam para conferência antes do TTL. */
const RETENTION_MS = 35 * 86_400_000;

export function spendRef(db: Firestore, day: string, part: number | 'alerts') {
  return db.doc(`globalSpend/${day}_${String(part)}`);
}

/** As partes do contador do dia; a soma delas é o gasto. */
export function spendRefs(db: Firestore, day: string) {
  return Array.from({ length: SPEND_SHARDS }, (_, part) => spendRef(db, day, part));
}

export function spendExpiresAt(at: Date): Timestamp {
  return Timestamp.fromMillis(safetyDay(at).resetsAt.getTime() + RETENTION_MS);
}

/**
 * Soma ao dia de Brasília em que `at` cai, na transação de quem muda o estado
 * da reserva: a mesma idempotência vale para o contador. Negativo devolve um
 * pior caso provisório; uma parte pode ficar negativa, a soma não.
 */
export function addSpend(tx: Transaction, db: Firestore, at: Date, nanoUsd: number): void {
  if (nanoUsd === 0) return;
  const day = safetyDay(at).key;
  tx.set(
    spendRef(db, day, Math.floor(Math.random() * SPEND_SHARDS)),
    { day, spentNanoUsd: FieldValue.increment(nanoUsd), expiresAt: spendExpiresAt(at) },
    { merge: true },
  );
}

/** Soma avulsa, para o custo que não passa por reserva (imagem grátis do dia). */
export async function recordSpend(db: Firestore, at: Date, nanoUsd: number): Promise<void> {
  await db.runTransaction((tx) => {
    addSpend(tx, db, at, nanoUsd);
    return Promise.resolve();
  });
}
