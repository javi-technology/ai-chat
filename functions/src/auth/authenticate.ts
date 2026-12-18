import type { Request, RequestHandler, Response } from 'express';
import { emailNotVerifiedError, unauthenticatedError } from '../errors';

/** Claims do ID token que a API usa (subconjunto do `DecodedIdToken` do Admin SDK). */
export interface VerifiedToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
  /** Momento do login, em segundos desde a época. */
  auth_time: number;
  /** Telefone vinculado ao usuário do Auth (verificado por SMS). */
  phone_number?: string;
  /**
   * Papel no javi-chat (#10), custom claim com prefixo do produto porque o
   * Auth é compartilhado com outros apps.
   */
  javiChatRole?: unknown;
}

/** Papéis da equipe: concessão manual de plano e créditos (#10). */
export type StaffRole = 'support' | 'admin';

function staffRoleOf(claim: unknown): StaffRole | null {
  return claim === 'support' || claim === 'admin' ? claim : null;
}

/** `auth.verifyIdToken` do Admin SDK, injetado para os testes não dependerem do Auth. */
export type VerifyIdToken = (idToken: string) => Promise<VerifiedToken>;

/** Usuário autenticado na requisição, guardado em `res.locals`. */
export interface AuthenticatedUser {
  uid: string;
  /** E-mail do login (claim `email`), ou `null`. Nunca vai para o log. */
  email: string | null;
  emailVerified: boolean;
  /** Momento do login, em segundos desde a época. */
  authTime: number;
  /** Há telefone vinculado ao login (claim `phone_number`). */
  phoneVerified: boolean;
  /** Papel da equipe (claim `javiChatRole`); `null` para usuário comum. */
  role: StaffRole | null;
}

const BEARER = /^Bearer (\S+)$/;

/** Token de `Authorization: Bearer`; nunca vai para o log. */
export function bearerToken(req: Request): string | null {
  return BEARER.exec(req.get('Authorization') ?? '')?.[1] ?? null;
}

/**
 * Valida `Authorization: Bearer <ID token>` com o Admin SDK (ADR 0001). O
 * token nunca é logado.
 */
export function authenticate(verifyIdToken: VerifyIdToken): RequestHandler {
  return async (req, res, next) => {
    const idToken = bearerToken(req);
    if (!idToken) {
      next(unauthenticatedError());
      return;
    }
    let token: VerifiedToken;
    try {
      token = await verifyIdToken(idToken);
    } catch {
      next(unauthenticatedError());
      return;
    }
    const user: AuthenticatedUser = {
      uid: token.uid,
      email: token.email ?? null,
      emailVerified: token.email_verified === true,
      authTime: token.auth_time,
      phoneVerified: typeof token.phone_number === 'string' && token.phone_number !== '',
      role: staffRoleOf(token.javiChatRole),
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
