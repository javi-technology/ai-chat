import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { planIdOf } from '../abuse/rate-limit-config';
import {
  accountDeletionPendingError,
  phoneNotVerifiedError,
  profileRequiredError,
} from '../errors';
import { accountDeletionRef } from './deletion-marker';
import { profileRef } from './profile';

export interface RequireAiChatUserDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  /**
   * Exige o telefone do Free (padrão). Os pagamentos (#10) dispensam: quem
   * paga não é a conta Free falsa que o telefone barra.
   */
  requirePhone?: boolean;
}

/**
 * Cadeia das rotas do chat: ID token válido, e-mail verificado, perfil
 * `users/{uid}` (só é usuário do ai-chat quem tem o perfil, ADR 0001) e, no
 * plano Free, telefone vinculado ao login (bloco 6: o Firebase só deixa um
 * telefone num usuário).
 */
export function requireAiChatUser({
  db,
  verifyIdToken,
  requirePhone = true,
}: RequireAiChatUserDeps): RequestHandler[] {
  const requireProfile: RequestHandler = async (_req, res, next) => {
    const user = currentUser(res);
    const [profile, deletion] = await Promise.all([
      profileRef(db, user.uid).get(),
      accountDeletionRef(db, user.uid).get(),
    ]);
    if (deletion.exists) {
      next(accountDeletionPendingError());
      return;
    }
    if (!profile.exists) {
      next(profileRequiredError());
      return;
    }
    const needsPhone =
      requirePhone && planIdOf(profile, user.uid) === 'free' && !user.phoneVerified;
    next(needsPhone ? phoneNotVerifiedError() : undefined);
  };
  return [authenticate(verifyIdToken), requireVerifiedEmail, requireProfile];
}
