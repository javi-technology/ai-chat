import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** Banco padrão `(default)` do projeto `aichat-a7bbe` (ADR 0001), em nam5 (multirregião EUA). */
export const DATABASE_NAME = '(default)';

export function getDb(): Firestore {
  const app = getApps()[0] ?? initializeApp();
  return getFirestore(app, DATABASE_NAME);
}
