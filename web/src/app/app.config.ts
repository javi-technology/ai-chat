import { provideHttpClient } from '@angular/common/http';
import {
  type ApplicationConfig,
  inject,
  InjectionToken,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { environment } from '../environments/environment';
import { routes } from './app.routes';
import { AuthGateway } from './core/auth/auth-gateway';
import { FirebaseAuthGateway } from './core/auth/firebase-auth-gateway';
import { APP_ENVIRONMENT } from './core/environment';
import { ChatData } from './core/chat/chat-data';
import { FirestoreChatData, firestoreReads } from './core/chat/firestore-chat-data';

/** Banco nomeado do ai-chat no Firestore (ADR 0001). */
const DATABASE_NAME = 'aichatdb';

const FIREBASE_APP = new InjectionToken<FirebaseApp>('FIREBASE_APP', {
  providedIn: 'root',
  factory: () => initializeApp(inject(APP_ENVIRONMENT).firebase),
});

function createChatData(): ChatData {
  const env = inject(APP_ENVIRONMENT);
  const db = getFirestore(inject(FIREBASE_APP), DATABASE_NAME);
  if (env.useEmulators) connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return new FirestoreChatData(firestoreReads(db));
}

function createAuthGateway(): AuthGateway {
  const env = inject(APP_ENVIRONMENT);
  const auth = getAuth(inject(FIREBASE_APP));
  if (env.useEmulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099');
    // No emulador o SMS usa códigos de teste e o reCAPTCHA não é exigido.
    auth.settings.appVerificationDisabledForTesting = true;
  }
  return new FirebaseAuthGateway(auth);
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideHttpClient(),
    { provide: APP_ENVIRONMENT, useValue: environment },
    { provide: AuthGateway, useFactory: createAuthGateway },
    { provide: ChatData, useFactory: createChatData },
  ],
};
