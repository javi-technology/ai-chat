import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AuthGateway, type SessionUser } from '../auth/auth-gateway';

/**
 * Sessão atual depois do estado inicial do Auth. O `whenReady()` guarda só o
 * primeiro estado (null no boot sem sessão); login e cadastro chegam depois
 * e só aparecem em `auth.user()`.
 */
async function currentUser(auth: AuthGateway): Promise<SessionUser | null> {
  await auth.whenReady();
  return auth.user() ?? null;
}

/** Exige sessão (verificada ou não). */
export const signedInGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const user = await currentUser(inject(AuthGateway));
  return user ? true : router.parseUrl('/login');
};

/**
 * Exige sessão com e-mail verificado. É só a experiência na tela: a API
 * repete a checagem em toda chamada (`403 EMAIL_NOT_VERIFIED`).
 */
export const verifiedGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const user = await currentUser(inject(AuthGateway));
  if (!user) return router.parseUrl('/login');
  return user.emailVerified ? true : router.parseUrl('/verify-email');
};

/** Telas de login e cadastro: quem já entrou vai para o início. */
export const guestGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const user = await currentUser(inject(AuthGateway));
  return user ? router.parseUrl('/') : true;
};

/**
 * Área do administrador (#136): exige e-mail verificado e o papel `admin`; o
 * suporte e o usuário comum voltam ao início. É só a experiência na tela: a
 * API responde `403` a quem não é admin.
 */
export const adminGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const auth = inject(AuthGateway);
  const user = await currentUser(auth);
  if (!user) return router.parseUrl('/login');
  if (!user.emailVerified) return router.parseUrl('/verify-email');
  let role: Awaited<ReturnType<AuthGateway['staffRole']>>;
  try {
    role = await auth.staffRole();
  } catch {
    return router.parseUrl('/');
  }
  // A conta trocou enquanto o papel era lido: o papel pode ser de outra pessoa.
  if (auth.user()?.uid !== user.uid) return router.parseUrl('/');
  return role === 'admin' ? true : router.parseUrl('/');
};
