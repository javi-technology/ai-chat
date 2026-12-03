import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** Banco nomeado `aichatdb` do ai-chat (ADR 0001), em nam5 (multirregião EUA). */
export const DATABASE_NAME = 'aichatdb';

export function getDb(): Firestore {
  const app = getApps()[0] ?? initializeApp();
  return getFirestore(app, DATABASE_NAME);
}
