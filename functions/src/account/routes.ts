import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { createProfileRequestSchema } from '@ai-chat/shared';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { profileNotFoundError, recentLoginRequiredError, termsNotAcceptedError } from '../errors';
import { deleteAccount } from './deletion';
import { createProfile, readProfile } from './profile';

export interface AccountRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  revokeSessions: (uid: string) => Promise<void>;
  now: () => Date;
}

/** Idade máxima do login para excluir a conta (claim `auth_time`). */
const RECENT_LOGIN_SECONDS = 5 * 60;

/** Rotas da conta do próprio usuário (`/me`). */
export function accountRoutes({
  db,
  verifyIdToken,
  revokeSessions,
  now,
}: AccountRoutesDeps): Router {
  const router = Router();
  const signedIn = [authenticate(verifyIdToken), requireVerifiedEmail];

  router.get('/me', ...signedIn, async (_req, res) => {
    const profile = await readProfile(db, currentUser(res).uid);
    if (!profile) throw profileNotFoundError();
    res.json(profile);
  });

  router.post('/me', ...signedIn, async (req, res) => {
    if (!createProfileRequestSchema.safeParse(req.body).success) throw termsNotAcceptedError();
    const { uid } = currentUser(res);
    const { profile, created } = await createProfile(db, uid, now());
    res.status(created ? 201 : 200).json(profile);
  });

  // Só exige autenticação e login recente: o direito de eliminação não
  // depende de e-mail verificado nem de perfil existente.
  router.delete('/me', authenticate(verifyIdToken), async (_req, res) => {
    const { uid, authTime } = currentUser(res);
    const loginAge = Math.floor(now().getTime() / 1000) - authTime;
    if (loginAge > RECENT_LOGIN_SECONDS) throw recentLoginRequiredError();
    await deleteAccount(db, uid, { revokeSessions });
    res.status(204).end();
  });

  return router;
}
