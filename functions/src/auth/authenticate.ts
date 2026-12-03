import type { RequestHandler, Response } from 'express';
import { emailNotVerifiedError, unauthenticatedError } from '../errors';

/** Claims do ID token que a API usa (subconjunto do `DecodedIdToken` do Admin SDK). */
export interface VerifiedToken {
  uid: string;
  email_verified?: boolean;
  /** Momento do login, em segundos desde a época. */
  auth_time: number;
  /** Telefone vinculado ao usuário do Auth (verificado por SMS). */
  phone_number?: string;
}

/** `auth.verifyIdToken` do Admin SDK, injetado para os testes não dependerem do Auth. */
export type VerifyIdToken = (idToken: string) => Promise<VerifiedToken>;

/** Usuário autenticado na requisição, guardado em `res.locals`. */
export interface AuthenticatedUser {
  uid: string;
  emailVerified: boolean;
  /** Momento do login, em segundos desde a época. */
  authTime: number;
  /** Há telefone vinculado ao login (claim `phone_number`). */
  phoneVerified: boolean;
}

const BEARER = /^Bearer (\S+)$/;

/**
 * Valida `Authorization: Bearer <ID token>` com o Admin SDK (ADR 0001). O
 * token nunca é logado.
 */
export function authenticate(verifyIdToken: VerifyIdToken): RequestHandler {
  return async (req, res, next) => {
    const match = BEARER.exec(req.get('Authorization') ?? '');
    if (!match?.[1]) {
      next(unauthenticatedError());
      return;
    }
    let token: VerifiedToken;
    try {
      token = await verifyIdToken(match[1]);
    } catch {
      next(unauthenticatedError());
      return;
    }
    const user: AuthenticatedUser = {
      uid: token.uid,
      emailVerified: token.email_verified === true,
      authTime: token.auth_time,
      phoneVerified: typeof token.phone_number === 'string' && token.phone_number !== '',
    };
    res.locals['user'] = user;
    next();
  };
}

/** Usuário gravado por `authenticate`; só existe depois dele na cadeia. */
export function currentUser(res: Response): AuthenticatedUser {
  const user = res.locals['user'] as AuthenticatedUser | undefined;
  if (!user) throw new Error('currentUser chamado antes de authenticate');
  return user;
}

/** Exige e-mail verificado no backend, não só na tela (`403 EMAIL_NOT_VERIFIED`). */
export const requireVerifiedEmail: RequestHandler = (_req, res, next) => {
  next(currentUser(res).emailVerified ? undefined : emailNotVerifiedError());
};
