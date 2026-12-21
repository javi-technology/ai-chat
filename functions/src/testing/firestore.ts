import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { DATABASE_NAME } from '../firestore/db';

/** Bucket padrão do projeto de teste no emulador do Storage (#126). */
export const TEST_BUCKET = 'demo-ai-chat.appspot.com';

/**
 * Firestore do emulador (`firebase emulators:exec` define
 * FIRESTORE_EMULATOR_HOST), no mesmo banco da produção (`DATABASE_NAME`).
 */
export function testDb(): Firestore {
  if (!process.env['FIRESTORE_EMULATOR_HOST']) {
    throw new Error('Rode os testes com `npm test -w functions` (emulador do Firestore).');
  }
  const app =
    getApps()[0] ?? initializeApp({ projectId: 'demo-ai-chat', storageBucket: TEST_BUCKET });
  return getFirestore(app, DATABASE_NAME);
}

/** Uid único por teste, para os testes não dividirem carteira. */
export function testUid(): string {
  return `test-${randomUUID()}`;
}

/**
 * Apaga a coleção global `reservations`. O emulador é compartilhado pela
 * suíte inteira e a reconciliação varre a coleção toda, então o teste que
 * a chama precisa começar sem as reservas deixadas pelos outros arquivos.
 */
export async function clearReservations(db: Firestore): Promise<void> {
  await db.recursiveDelete(db.collection('reservations'));
}

/** Grava um fator pontos/USD (e, na recarga, pontos/R$) e o marca como vigente. */
export async function seedConversionRate(
  db: Firestore,
  id: string,
  pointsPerUsd: number,
  extra: { pointsPerBrl?: number } = {},
): Promise<void> {
  await db.doc(`conversionRates/${id}`).set({ pointsPerUsd, ...extra });
  await db.doc('config/billing').set({ conversionRateId: id });
}

/** Soma dos lançamentos do ledger do usuário, em micropontos. */
export async function ledgerSum(db: Firestore, uid: string): Promise<number> {
  const entries = await db.collection(`users/${uid}/ledger`).get();
  return entries.docs.reduce((sum, d) => sum + (d.get('amountMicropoints') as number), 0);
}

/**
 * Espera máxima por lock de documento no emulador do Firestore
 * (`LOCK_ACQUIRE_TIMEOUT`, fixo em 2 s no cloud-firestore-emulator v1.22.0).
 * Transações que leem o mesmo documento e depois escrevem nele travam umas
 * às outras na promoção do lock; o emulador só desfaz o impasse abortando por
 * tempo (`10 ABORTED: Transaction lock timeout.`), e o SDK tenta de novo.
 */
export const EMULATOR_LOCK_TIMEOUT_MS = 2_000;

/**
 * Folga por tentativa para as chamadas ao emulador: uma transação sem disputa
 * leva menos de 150 ms nas medições da #61.
 */
export const EMULATOR_ATTEMPT_OVERHEAD_MS = 500;

/** Retry de transação do SDK (`@google-cloud/firestore`): backoff com jitter de ±50%. */
export const SDK_TRANSACTION_RETRY = {
  maxAttempts: 5,
  initialBackoffMs: 1_000,
  backoffFactor: 1.5,
  maxJitter: 0.5,
} as const;

/**
 * Prazo de um teste com transações concorrentes no mesmo documento: o pior
 * caso que o SDK ainda aceita, com todas as tentativas presas no lock do
 * emulador e o maior backoff entre elas. Cortar antes disso derruba uma
 * transação que ainda está progredindo; depois, o próprio SDK falha com
 * ABORTED, e o teste mostra esse erro real em vez de um timeout.
 */
export function contendedTransactionTimeoutMs(): number {
  const { maxAttempts, initialBackoffMs, backoffFactor, maxJitter } = SDK_TRANSACTION_RETRY;
  let total = maxAttempts * (EMULATOR_LOCK_TIMEOUT_MS + EMULATOR_ATTEMPT_OVERHEAD_MS);
  for (let retry = 0; retry < maxAttempts - 1; retry++) {
    total += initialBackoffMs * backoffFactor ** retry * (1 + maxJitter);
  }
  return Math.ceil(total);
}

/**
 * Tempo-limite dos testes que disputam o mesmo documento de propósito
 * (transações simultâneas). No emulador, cada rodada de disputa custa a
 * espera da trava (~2 s) mais o recuo do SDK antes da nova tentativa (1 s no
 * mínimo): medido em ~3 s isolado e perto dos 5 s padrão do Vitest com a
 * suíte inteira (#111). Cobre a disputa esperada; não é laço sem fim, porque
 * o SDK desiste depois de 5 tentativas.
 */
export const CONTENTION_TIMEOUT_MS = 15_000;
