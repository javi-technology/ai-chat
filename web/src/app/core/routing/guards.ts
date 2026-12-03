import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AuthGateway } from '../auth/auth-gateway';

/** Exige sessão (verificada ou não). */
export const signedInGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const user = await inject(AuthGateway).whenReady();
  return user ? true : router.parseUrl('/login');
};

/**
 * Exige sessão com e-mail verificado. É só a experiência na tela: a API
 * repete a checagem em toda chamada (`403 EMAIL_NOT_VERIFIED`).
 */
export const verifiedGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const auth = inject(AuthGateway);
  const user = (await auth.whenReady()) && auth.user();
  if (!user) return router.parseUrl('/login');
  return user.emailVerified ? true : router.parseUrl('/verify-email');
};

/** Telas de login e cadastro: quem já entrou vai para o início. */
export const guestGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const user = await inject(AuthGateway).whenReady();
  return user ? router.parseUrl('/') : true;
};
