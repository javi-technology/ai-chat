import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  clearReservations,
  contendedTransactionTimeoutMs,
  EMULATOR_ATTEMPT_OVERHEAD_MS,
  EMULATOR_LOCK_TIMEOUT_MS,
  SDK_TRANSACTION_RETRY,
  testDb,
  testUid,
} from './firestore';

// O SDK não exporta nos tipos as constantes de retry; lê do pacote instalado
// (o mesmo que o firebase-admin usa) para o teste quebrar se elas mudarem.
const requireHere = createRequire(import.meta.url);
const sdkEntry = createRequire(requireHere.resolve('firebase-admin/firestore')).resolve(
  '@google-cloud/firestore',
);
const sdk = requireHere(sdkEntry) as { DEFAULT_MAX_TRANSACTION_ATTEMPTS: number };
const backoff = requireHere(join(dirname(sdkEntry), 'backoff.js')) as {
  DEFAULT_BACKOFF_INITIAL_DELAY_MS: number;
  DEFAULT_BACKOFF_FACTOR: number;
};

describe('contendedTransactionTimeoutMs', () => {
  it('segue o retry de transação do SDK instalado', () => {
    expect(SDK_TRANSACTION_RETRY.maxAttempts).toBe(sdk.DEFAULT_MAX_TRANSACTION_ATTEMPTS);
    expect(SDK_TRANSACTION_RETRY.initialBackoffMs).toBe(backoff.DEFAULT_BACKOFF_INITIAL_DELAY_MS);
    expect(SDK_TRANSACTION_RETRY.backoffFactor).toBe(backoff.DEFAULT_BACKOFF_FACTOR);
  });

  it('cobre todas as tentativas presas no lock do emulador e o maior backoff entre elas', () => {
    // 5 tentativas × (2 s de lock + folga) + backoffs máximos (1,5 + 2,25 + 3,375 + 5,0625 s).
    const waits = 5 * (EMULATOR_LOCK_TIMEOUT_MS + EMULATOR_ATTEMPT_OVERHEAD_MS);
    expect(contendedTransactionTimeoutMs()).toBe(Math.ceil(waits + 12_187.5));
  });
});

describe('clearReservations', () => {
  const db = testDb();

  it('apaga as reservas deixadas por outros testes, sem tocar no resto do banco', async () => {
    const uid = testUid();
    await db.doc(`reservations/${uid}_req-1`).set({ uid, status: 'pending_cost' });
    await db.doc(`reservations/${uid}_req-2`).set({ uid, status: 'open' });
    await db.doc(`wallets/${uid}`).set({ topupMicropoints: 1_000 });

    await clearReservations(db);

    expect((await db.collection('reservations').get()).empty).toBe(true);
    expect((await db.doc(`wallets/${uid}`).get()).exists).toBe(true);
  });
});
