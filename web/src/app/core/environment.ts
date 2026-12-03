import { InjectionToken } from '@angular/core';
import type { FirebaseOptions } from 'firebase/app';

/** Configuração do app por ambiente (`src/environments`). */
export interface AppEnvironment {
  /** URL base da função `chatApi`, chamada direto (não pelo Hosting). */
  apiBaseUrl: string;
  /** Configuração pública do app web no Firebase (não é segredo). */
  firebase: FirebaseOptions;
  /** Liga o SDK aos emuladores locais (Auth). */
  useEmulators: boolean;
}

export const APP_ENVIRONMENT = new InjectionToken<AppEnvironment>('APP_ENVIRONMENT');
