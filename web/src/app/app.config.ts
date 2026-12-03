import { provideHttpClient } from '@angular/common/http';
import { type ApplicationConfig, inject, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter } from '@angular/router';
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { environment } from '../environments/environment';
import { routes } from './app.routes';
import { AuthGateway } from './core/auth/auth-gateway';
import { FirebaseAuthGateway } from './core/auth/firebase-auth-gateway';
import { APP_ENVIRONMENT } from './core/environment';

function createAuthGateway(): AuthGateway {
  const env = inject(APP_ENVIRONMENT);
  const auth = getAuth(initializeApp(env.firebase));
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
  ],
};
