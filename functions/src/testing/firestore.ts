import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { DATABASE_NAME } from '../firestore/db';

/**
 * Firestore do emulador (`firebase emulators:exec` define
 * FIRESTORE_EMULATOR_HOST), no mesmo banco nomeado da produção (`DATABASE_NAME`).
 */
export function testDb(): Firestore {
  if (!process.env['FIRESTORE_EMULATOR_HOST']) {
    throw new Error('Rode os testes com `npm test -w functions` (emulador do Firestore).');
  }
  const app = getApps()[0] ?? initializeApp({ projectId: 'demo-ai-chat' });
  return getFirestore(app, DATABASE_NAME);
}

/** Uid único por teste, para os testes não dividirem carteira. */
export function testUid(): string {
  return `test-${randomUUID()}`;
}

/** Grava um fator pontos/USD e o marca como vigente. */
export async function seedConversionRate(
  db: Firestore,
  id: string,
  pointsPerUsd: number,
): Promise<void> {
  await db.doc(`conversionRates/${id}`).set({ pointsPerUsd });
  await db.doc('config/billing').set({ conversionRateId: id });
}

/** Soma dos lançamentos do ledger do usuário, em micropontos. */
export async function ledgerSum(db: Firestore, uid: string): Promise<number> {
  const entries = await db.collection(`users/${uid}/ledger`).get();
  return entries.docs.reduce((sum, d) => sum + (d.get('amountMicropoints') as number), 0);
}
