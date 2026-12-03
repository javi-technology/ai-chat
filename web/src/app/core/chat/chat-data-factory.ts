import { inject } from '@angular/core';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { APP_ENVIRONMENT } from '../environment';
import { FIREBASE_APP } from '../firebase-app';
import type { ChatData } from './chat-data';
import { FirestoreChatData, firestoreReads } from './firestore-chat-data';

/** Banco nomeado do ai-chat no Firestore (ADR 0001). */
const DATABASE_NAME = 'aichatdb';

/**
 * `ChatData` pelo Firestore. Fica fora do `app.config` para o SDK do
 * Firestore ir no chunk do chat, não no bundle inicial.
 */
export function createChatData(): ChatData {
  const env = inject(APP_ENVIRONMENT);
  const db = getFirestore(inject(FIREBASE_APP), DATABASE_NAME);
  if (env.useEmulators) connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return new FirestoreChatData(firestoreReads(db));
}
