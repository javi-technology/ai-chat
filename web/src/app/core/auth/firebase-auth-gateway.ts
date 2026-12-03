import { signal } from '@angular/core';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  RecaptchaVerifier,
  createUserWithEmailAndPassword,
  linkWithPhoneNumber,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type AuthCredential,
  type ApplicationVerifier,
  type AuthProvider,
  type ConfirmationResult,
  type User,
} from 'firebase/auth';
import { AuthGateway, type SessionUser, type SignInProvider } from './auth-gateway';

/** Funções do SDK usadas pelo gateway; injetadas para os testes sem rede. */
export interface FirebaseAuthSdk {
  onAuthStateChanged: (auth: Auth, next: (user: User | null) => void) => () => void;
  createUserWithEmailAndPassword: typeof createUserWithEmailAndPassword;
  signInWithEmailAndPassword: typeof signInWithEmailAndPassword;
  signOut: typeof signOut;
  sendEmailVerification: (user: User) => Promise<void>;
  sendPasswordResetEmail: (auth: Auth, email: string) => Promise<void>;
  reauthenticateWithCredential: (user: User, credential: AuthCredential) => Promise<unknown>;
  reauthenticateWithPopup: (user: User, provider: AuthProvider) => Promise<unknown>;
  emailCredential: (email: string, password: string) => AuthCredential;
  googleProvider: () => AuthProvider;
  recaptchaVerifier: (auth: Auth, container: HTMLElement) => ClearableVerifier;
  linkWithPhoneNumber: (
    user: User,
    phoneNumber: string,
    verifier: ApplicationVerifier,
  ) => Promise<Pick<ConfirmationResult, 'confirm'>>;
}

export type ClearableVerifier = ApplicationVerifier & { clear: () => void };

export const FIREBASE_AUTH_SDK: FirebaseAuthSdk = {
  onAuthStateChanged: (auth, next) => onAuthStateChanged(auth, next),
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendEmailVerification: (user) => sendEmailVerification(user),
  sendPasswordResetEmail: (auth, email) => sendPasswordResetEmail(auth, email),
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  emailCredential: (email, password) => EmailAuthProvider.credential(email, password),
  googleProvider: () => new GoogleAuthProvider(),
  recaptchaVerifier: (auth, container) =>
    new RecaptchaVerifier(auth, container, { size: 'invisible' }),
  linkWithPhoneNumber: (user, phoneNumber, verifier) =>
    linkWithPhoneNumber(user, phoneNumber, verifier),
};

function providerOf(user: User): SignInProvider {
  const ids = user.providerData.map((p) => p.providerId);
  if (ids.includes('password')) return 'password';
  if (ids.includes('google.com')) return 'google.com';
  return 'other';
}

function toSessionUser(user: User | null): SessionUser | null {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    signInProvider: providerOf(user),
    phoneNumber: user.phoneNumber,
  };
}

export class FirebaseAuthGateway extends AuthGateway {
  private readonly state = signal<SessionUser | null | undefined>(undefined);
  readonly user = this.state.asReadonly();
  private readonly ready: Promise<SessionUser | null>;
  private phoneConfirmation: Pick<ConfirmationResult, 'confirm'> | undefined;

  constructor(
    private readonly auth: Auth,
    private readonly sdk: FirebaseAuthSdk = FIREBASE_AUTH_SDK,
  ) {
    super();
    this.ready = new Promise((resolve) => {
      sdk.onAuthStateChanged(auth, (user) => {
        const session = toSessionUser(user);
        this.state.set(session);
        resolve(session);
      });
    });
  }

  whenReady(): Promise<SessionUser | null> {
    return this.ready;
  }

  async signUp(email: string, password: string): Promise<string> {
    const { user } = await this.sdk.createUserWithEmailAndPassword(this.auth, email, password);
    await this.sdk.sendEmailVerification(user);
    return user.uid;
  }

  async signIn(email: string, password: string): Promise<void> {
    await this.sdk.signInWithEmailAndPassword(this.auth, email, password);
  }

  async signOut(): Promise<void> {
    await this.sdk.signOut(this.auth);
  }

  async sendVerificationEmail(): Promise<void> {
    await this.sdk.sendEmailVerification(this.requireUser());
  }

  async reloadUser(): Promise<void> {
    const user = this.requireUser();
    await user.reload();
    // O claim email_verified só muda no backend com um token novo.
    await user.getIdToken(true);
    this.state.set(toSessionUser(user));
  }

  async sendPasswordReset(email: string): Promise<void> {
    await this.sdk.sendPasswordResetEmail(this.auth, email);
  }

  async reauthenticate(password?: string): Promise<void> {
    const user = this.requireUser();
    if (providerOf(user) === 'password') {
      await this.sdk.reauthenticateWithCredential(
        user,
        this.sdk.emailCredential(user.email ?? '', password ?? ''),
      );
      return;
    }
    await this.sdk.reauthenticateWithPopup(user, this.sdk.googleProvider());
  }

  async sendPhoneCode(phoneNumber: string, recaptchaContainer: HTMLElement): Promise<void> {
    const user = this.requireUser();
    const verifier = this.sdk.recaptchaVerifier(this.auth, recaptchaContainer);
    try {
      this.phoneConfirmation = await this.sdk.linkWithPhoneNumber(user, phoneNumber, verifier);
    } finally {
      verifier.clear();
    }
  }

  async confirmPhoneCode(code: string): Promise<void> {
    if (!this.phoneConfirmation) throw new Error('Nenhum SMS enviado.');
    await this.phoneConfirmation.confirm(code);
    this.phoneConfirmation = undefined;
    const user = this.requireUser();
    await user.getIdToken(true);
    this.state.set(toSessionUser(user));
  }

  async idToken(): Promise<string> {
    return this.requireUser().getIdToken();
  }

  private requireUser(): User {
    const user = this.auth.currentUser;
    if (!user) throw new Error('Sem sessão ativa.');
    return user;
  }
}
