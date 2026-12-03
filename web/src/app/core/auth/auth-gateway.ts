import type { Signal } from '@angular/core';

/** Provedor do login atual; define como reautenticar. */
export type SignInProvider = 'password' | 'google.com' | 'other';

export interface SessionUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  signInProvider: SignInProvider;
}

/**
 * Sessão do Firebase Auth vista pelo app. O ai-chat não guarda senha nem
 * gerencia sessão própria (ADR 0001); a API valida o ID token a cada chamada.
 */
export abstract class AuthGateway {
  /** `undefined` enquanto o Auth não informou o estado inicial. */
  abstract readonly user: Signal<SessionUser | null | undefined>;
  abstract whenReady(): Promise<SessionUser | null>;
  /** Cria a conta e envia o e-mail de verificação; devolve o uid. */
  abstract signUp(email: string, password: string): Promise<string>;
  abstract signIn(email: string, password: string): Promise<void>;
  abstract signOut(): Promise<void>;
  abstract sendVerificationEmail(): Promise<void>;
  /** Recarrega o usuário e renova o token, para refletir o e-mail verificado. */
  abstract reloadUser(): Promise<void>;
  abstract sendPasswordReset(email: string): Promise<void>;
  /** Senha para conta de e-mail e senha; popup para Google e outros provedores. */
  abstract reauthenticate(password?: string): Promise<void>;
  abstract idToken(): Promise<string>;
}
