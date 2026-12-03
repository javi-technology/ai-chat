import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { profileRequiredError } from '../errors';
import { profileRef } from './profile';

export interface RequireAiChatUserDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
}

/**
 * Cadeia das rotas do chat: ID token válido, e-mail verificado e perfil
 * `users/{uid}` (só é usuário do ai-chat quem tem o perfil, ADR 0001).
 */
export function requireAiChatUser({ db, verifyIdToken }: RequireAiChatUserDeps): RequestHandler[] {
  const requireProfile: RequestHandler = async (_req, res, next) => {
    const profile = await profileRef(db, currentUser(res).uid).get();
    next(profile.exists ? undefined : profileRequiredError());
  };
  return [authenticate(verifyIdToken), requireVerifiedEmail, requireProfile];
}
