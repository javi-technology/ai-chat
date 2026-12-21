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
import { detectAutomation, rateLimitProfileCreation } from '../abuse/rate-limit';
import { deleteAccount, type CancelSubscription } from './deletion';
import type { ImageStore } from '../storage/image-store';
import type { ReviewAccount } from './require-user';
import { createProfile, readProfile } from './profile';

export interface AccountRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  ipHashSecret: () => string;
  now: () => Date;
  /** Cancela a assinatura da Stripe na exclusão da conta (#10). */
  cancelSubscription: CancelSubscription;
  /** Revisão sob demanda da conta (#111): o `GET /me` devolve o plano revisado. */
  reviewAccount: ReviewAccount;
  /** Imagens geradas no Storage (#126), apagadas com a conta. */
  images: ImageStore;
}

/** Idade máxima do login para excluir a conta (claim `auth_time`). */
const RECENT_LOGIN_SECONDS = 5 * 60;

/** Rotas da conta do próprio usuário (`/me`). */
export function accountRoutes({
  db,
  verifyIdToken,
  ipHashSecret,
  now,
  cancelSubscription,
  reviewAccount,
  images,
}: AccountRoutesDeps): Router {
  const router = Router();
  const automation = detectAutomation({ db, now });
  const signedIn = [authenticate(verifyIdToken), requireVerifiedEmail, automation];

  router.get('/me', ...signedIn, async (_req, res) => {
    const { uid } = currentUser(res);
    await reviewAccount(uid);
    const profile = await readProfile(db, uid);
    if (!profile) throw profileNotFoundError();
    res.json(profile);
  });

  router.post(
    '/me',
    ...signedIn,
    rateLimitProfileCreation({ db, ipHashSecret, now }),
    async (req, res) => {
      if (!createProfileRequestSchema.safeParse(req.body).success) throw termsNotAcceptedError();
      const { uid } = currentUser(res);
      const { profile, created } = await createProfile(db, uid, now());
      res.status(created ? 201 : 200).json(profile);
    },
  );

  // Só exige autenticação e login recente: o direito de eliminação não
  // depende de e-mail verificado nem de perfil existente.
  router.delete('/me', authenticate(verifyIdToken), automation, async (_req, res) => {
    const { uid, authTime } = currentUser(res);
    const loginAge = Math.floor(now().getTime() / 1000) - authTime;
    if (loginAge > RECENT_LOGIN_SECONDS) throw recentLoginRequiredError();
    await deleteAccount(db, uid, cancelSubscription, images);
    res.status(204).end();
  });

  return router;
}
