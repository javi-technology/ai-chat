import { InjectionToken, inject } from '@angular/core';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import { APP_ENVIRONMENT } from './environment';

/** App do Firebase, único para o Auth e o Firestore. */
export const FIREBASE_APP = new InjectionToken<FirebaseApp>('FIREBASE_APP', {
  providedIn: 'root',
  factory: () => initializeApp(inject(APP_ENVIRONMENT).firebase),
});
