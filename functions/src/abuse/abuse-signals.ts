import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

/** Sinais passivos de automação ou revenda (bloco 6). Nunca bloqueiam. */
export type AbuseSignal = 'non_browser_user_agent' | 'rate_limited';

/** Quanto tempo o contador diário fica antes do TTL apagar. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const NON_BROWSER =
  /headless|bot|crawler|spider|curl|wget|python|node-fetch|axios|go-http|okhttp|java\/|postman|insomnia|httpie/i;

/** User-Agent de navegador comum; scripts e navegadores headless não passam. */
export function isBrowserUserAgent(userAgent: string | undefined): boolean {
  if (!userAgent?.startsWith('Mozilla/5.0')) return false;
  return !NON_BROWSER.test(userAgent);
}

function saoPauloDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
}

/**
 * Registra um sinal: contador diário em `abuseSignals/{uid}_{AAAA-MM-DD}` e
 * evento `abuse_signal` no log, só com `uid`, sinal e contagem (sem IP, sem
 * User-Agent, sem conteúdo). Detecção passiva: ninguém é bloqueado por isso.
 */
export async function recordAbuseSignal(
  db: Firestore,
  uid: string,
  signal: AbuseSignal,
  now: Date,
): Promise<void> {
  const ref = db.doc(`abuseSignals/${uid}_${saoPauloDate(now)}`);
  const count = await db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    const next = ((doc.get(`signals.${signal}`) as number | undefined) ?? 0) + 1;
    tx.set(
      ref,
      {
        uid,
        signals: { [signal]: next },
        expiresAt: Timestamp.fromMillis(now.getTime() + RETENTION_MS),
      },
      { merge: true },
    );
    return next;
  });
  logger.info('abuse_signal', { uid, signal, count });
}
