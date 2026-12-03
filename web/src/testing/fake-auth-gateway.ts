import { signal } from '@angular/core';
import { AuthGateway, type SessionUser } from '../app/core/auth/auth-gateway';

export const VERIFIED_USER: SessionUser = {
  uid: 'ana',
  email: 'ana@example.com',
  emailVerified: true,
  signInProvider: 'password',
  phoneNumber: '+5511999990000',
};

/** AuthGateway em memória para testes de tela e guarda. */
export class FakeAuthGateway extends AuthGateway {
  readonly state = signal<SessionUser | null | undefined>(VERIFIED_USER);
  readonly user = this.state.asReadonly();

  whenReady = vi.fn(() => Promise.resolve(this.state() ?? null));
  signUp = vi.fn<(email: string, password: string) => Promise<string>>(() =>
    Promise.resolve('ana'),
  );
  signIn = vi.fn<(email: string, password: string) => Promise<void>>(() => Promise.resolve());
  signOut = vi.fn(() => Promise.resolve());
  sendVerificationEmail = vi.fn(() => Promise.resolve());
  reloadUser = vi.fn(() => Promise.resolve());
  sendPasswordReset = vi.fn<(email: string) => Promise<void>>(() => Promise.resolve());
  reauthenticate = vi.fn<(password?: string) => Promise<void>>(() => Promise.resolve());
  idToken = vi.fn(() => Promise.resolve('id-token'));
  sendPhoneCode = vi.fn<(phoneNumber: string, container: HTMLElement) => Promise<void>>(() =>
    Promise.resolve(),
  );
  confirmPhoneCode = vi.fn<(code: string) => Promise<void>>(() => Promise.resolve());
}

export function authError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

/** Deixa as promessas pendentes andarem e o Angular renderizar. */
export async function settle(fixture: { whenStable: () => Promise<unknown> }): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await fixture.whenStable();
}
