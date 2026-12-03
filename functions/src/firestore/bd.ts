import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** Banco nomeado do ai-chat (ADR 0001), em southamerica-east1. */
export const NOME_DO_BANCO = 'ai-chat';

export function bd(): Firestore {
  const app = getApps()[0] ?? initializeApp();
  return getFirestore(app, NOME_DO_BANCO);
}
