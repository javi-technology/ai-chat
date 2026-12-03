import { signal } from '@angular/core';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type AuthCredential,
  type AuthProvider,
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
}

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
  };
}

export class FirebaseAuthGateway extends AuthGateway {
  private readonly state = signal<SessionUser | null | undefined>(undefined);
  readonly user = this.state.asReadonly();
  private readonly ready: Promise<SessionUser | null>;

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

  async idToken(): Promise<string> {
    return this.requireUser().getIdToken();
  }

  private requireUser(): User {
    const user = this.auth.currentUser;
    if (!user) throw new Error('Sem sessão ativa.');
    return user;
  }
}
