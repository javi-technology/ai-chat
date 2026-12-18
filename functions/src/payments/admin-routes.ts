import { Router, type RequestHandler } from 'express';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { adminCreditGrantRequestSchema, adminPlanGrantRequestSchema } from '@ai-chat/shared';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { creditTopUp } from '../billing/credits';
import { MICROPOINTS_PER_POINT } from '../billing/conversion';
import { forbiddenError, invalidRequestError, profileNotFoundError } from '../errors';
import { updateAccount } from './accounts';

export interface AdminRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
}

const requireStaff: RequestHandler = (_req, res, next) => {
  next(currentUser(res).role === null ? forbiddenError() : undefined);
};

/**
 * Concessão manual de plano e de créditos pela equipe (#10): papel `support`
 * ou `admin` no claim `javiChatRole`. Cada concessão grava `adminAudit/{id}`
 * na mesma transação (ator, papel, alvo, o que foi dado e o motivo); o motivo
 * fica só na auditoria, nunca no log.
 */
export function adminRoutes({ db, verifyIdToken, now }: AdminRoutesDeps): Router {
  const router = Router();
  const staff = [authenticate(verifyIdToken), requireVerifiedEmail, requireStaff];

  async function requireProfile(uid: string): Promise<void> {
    if (!(await db.doc(`users/${uid}`).get()).exists) throw profileNotFoundError();
  }

  router.post('/admin/grants/plan', ...staff, async (req, res) => {
    const parsed = adminPlanGrantRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequestError();
    const { uid, planId, endsAt, reason, requestId } = parsed.data;
    const at = now();
    const endsAtMs = endsAt === null ? null : Date.parse(endsAt);
    if (planId !== null && endsAtMs !== null && endsAtMs <= at.getTime()) {
      throw invalidRequestError();
    }
    await requireProfile(uid);
    const actor = currentUser(res);
    const action = planId === null ? 'revoke_plan' : 'grant_plan';
    const entitlement = await updateAccount(
      db,
      uid,
      at,
      (account) => ({
        ...account,
        manualGrant:
          planId === null
            ? null
            : { planId, endsAtMs, grantedBy: actor.uid, reason, grantedAtMs: at.getTime() },
      }),
      (tx) => {
        tx.set(db.doc(`adminAudit/plan-${requestId}`), {
          action,
          actorUid: actor.uid,
          actorRole: actor.role,
          targetUid: uid,
          planId,
          endsAt,
          reason,
          createdAt: Timestamp.fromDate(at),
        });
      },
    );
    logger.info('billing.admin_grant', { action, actorUid: actor.uid, targetUid: uid });
    res.json({ planId: entitlement.planId, planSource: entitlement.source });
  });

  router.post('/admin/grants/credits', ...staff, async (req, res) => {
    const parsed = adminCreditGrantRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequestError();
    const { uid, points, reason, requestId } = parsed.data;
    await requireProfile(uid);
    const actor = currentUser(res);
    const auditId = `credits-${requestId}`;
    await creditTopUp(db, {
      uid,
      eventId: `manual-${requestId}`,
      micropoints: points * MICROPOINTS_PER_POINT,
      source: 'manual',
      reference: { gatewayEventId: `manual-${requestId}`, gatewayObjectId: auditId },
      alsoWrite: (tx) => {
        tx.set(db.doc(`adminAudit/${auditId}`), {
          action: 'grant_credits',
          actorUid: actor.uid,
          actorRole: actor.role,
          targetUid: uid,
          points,
          reason,
          createdAt: Timestamp.fromDate(now()),
        });
      },
    });
    logger.info('billing.admin_grant', {
      action: 'grant_credits',
      actorUid: actor.uid,
      targetUid: uid,
    });
    res.json({ points });
  });

  return router;
}
