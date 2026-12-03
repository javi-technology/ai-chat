import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { planIdOf } from '../abuse/rate-limit-config';
import { phoneNotVerifiedError, profileRequiredError } from '../errors';
import { profileRef } from './profile';

export interface RequireAiChatUserDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
}

/**
 * Cadeia das rotas do chat: ID token válido, e-mail verificado, perfil
 * `users/{uid}` (só é usuário do ai-chat quem tem o perfil, ADR 0001) e, no
 * plano Free, telefone vinculado ao login (bloco 6: o Firebase só deixa um
 * telefone num usuário).
 */
export function requireAiChatUser({ db, verifyIdToken }: RequireAiChatUserDeps): RequestHandler[] {
  const requireProfile: RequestHandler = async (_req, res, next) => {
    const user = currentUser(res);
    const profile = await profileRef(db, user.uid).get();
    if (!profile.exists) {
      next(profileRequiredError());
      return;
    }
    const needsPhone = planIdOf(profile, user.uid) === 'free' && !user.phoneVerified;
    next(needsPhone ? phoneNotVerifiedError() : undefined);
  };
  return [authenticate(verifyIdToken), requireVerifiedEmail, requireProfile];
}
