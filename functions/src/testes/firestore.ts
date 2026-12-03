import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/**
 * Firestore do emulador (`firebase emulators:exec` define
 * FIRESTORE_EMULATOR_HOST), no banco nomeado `ai-chat`.
 */
export function bdDeTeste(): Firestore {
  if (!process.env['FIRESTORE_EMULATOR_HOST']) {
    throw new Error('Rode os testes com `npm test -w functions` (emulador do Firestore).');
  }
  const app = getApps()[0] ?? initializeApp({ projectId: 'demo-ai-chat' });
  return getFirestore(app, 'ai-chat');
}

/** Uid único por teste, para os testes não dividirem carteira. */
export function uidDeTeste(): string {
  return `teste-${randomUUID()}`;
}

/** Grava um fator pontos/USD e o marca como vigente. */
export async function semearFator(db: Firestore, id: string, pointsPerUsd: number): Promise<void> {
  await db.doc(`conversionRates/${id}`).set({ pointsPerUsd });
  await db.doc('config/billing').set({ conversionRateId: id });
}

/** Soma dos lançamentos do ledger do usuário, em micropontos. */
export async function somaDoLedger(db: Firestore, uid: string): Promise<number> {
  const lancamentos = await db.collection(`users/${uid}/ledger`).get();
  return lancamentos.docs.reduce((soma, d) => soma + (d.get('amountMicropoints') as number), 0);
}
