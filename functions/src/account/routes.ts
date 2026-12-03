import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { createProfileRequestSchema } from '@ai-chat/shared';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { profileNotFoundError, termsNotAcceptedError } from '../errors';
import { createProfile, readProfile } from './profile';

export interface AccountRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
}

/** Rotas da conta do próprio usuário (`/me`). */
export function accountRoutes({ db, verifyIdToken, now }: AccountRoutesDeps): Router {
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

  return router;
}
