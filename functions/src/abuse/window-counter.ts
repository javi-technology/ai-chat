import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { QuotaResult } from './memory-limiter';

export interface RateWindow {
  /** Prefixo dos campos no documento (`<name>Start`, `<name>Count`). */
  name: string;
  limit: number;
  windowMs: number;
}

/**
 * Consome uma unidade em todas as janelas fixas de `rateLimits/{id}`, numa
 * transação (requisições simultâneas não passam do limite). Se alguma janela
 * estiver cheia, recusa sem contar e devolve a maior espera. `expiresAt`
 * alimenta a política de TTL do Firestore.
 */
export async function consumeWindows(
  db: Firestore,
  id: string,
  windows: readonly RateWindow[],
  now: Date,
): Promise<QuotaResult> {
  const time = now.getTime();
  const ref = db.doc(`rateLimits/${id}`);
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    const update: Record<string, unknown> = {};
    let retryAfterSeconds = 0;
    let expiresAt = time;
    for (const { name, limit, windowMs } of windows) {
      const start = Math.floor(time / windowMs) * windowMs;
      const sameWindow = doc.get(`${name}Start`) === start;
      const count = sameWindow ? (doc.get(`${name}Count`) as number) : 0;
      const end = start + windowMs;
      if (count >= limit) {
        retryAfterSeconds = Math.max(retryAfterSeconds, Math.ceil((end - time) / 1000));
      }
      update[`${name}Start`] = start;
      update[`${name}Count`] = count + 1;
      expiresAt = Math.max(expiresAt, end);
    }
    if (retryAfterSeconds > 0) return { allowed: false, retryAfterSeconds };
    tx.set(ref, { ...update, expiresAt: Timestamp.fromMillis(expiresAt) }, { merge: true });
    return { allowed: true };
  });
}
