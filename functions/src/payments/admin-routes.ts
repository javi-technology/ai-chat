import { Router, type RequestHandler } from 'express';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  adminCreditGrantRequestSchema,
  adminPlanGrantRequestSchema,
  adminRefundRequestSchema,
} from '@ai-chat/shared';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { creditTopUp } from '../billing/credits';
import { MICROPOINTS_PER_POINT } from '../billing/conversion';
import {
  forbiddenError,
  invalidRequestError,
  paymentAlreadyReversedError,
  paymentNotFoundError,
  profileNotFoundError,
  refundNotEligibleError,
  refundWindowExpiredError,
} from '../errors';
import { billingAccountRef, creditDueAnnualMonths, updateAccount } from './accounts';
import { resolveEntitlement } from './entitlement';
import { REFUND_WINDOW_MS, readStripePayment, reversePayment } from './charges';
import type { StripeGateway } from './gateway';

export interface AdminRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
  /** Reembolso na Stripe (#10). */
  gateway: StripeGateway;
}

const requireStaff: RequestHandler = (_req, res, next) => {
  next(currentUser(res).role === null ? forbiddenError() : undefined);
};

/**
 * Concessão manual de plano e de créditos e reembolso pela equipe (#10): papel `support`
 * ou `admin` no claim `javiChatRole`. Cada concessão grava `adminAudit/{id}`
 * na mesma transação (ator, papel, alvo, o que foi dado e o motivo); o motivo
 * fica só na auditoria, nunca no log.
 */
export function adminRoutes({ db, verifyIdToken, now, gateway }: AdminRoutesDeps): Router {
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
    // Replay do mesmo pedido: não refaz a concessão nem sobrescreve a auditoria.
    const auditRef = db.doc(`adminAudit/plan-${requestId}`);
    if ((await auditRef.get()).exists) {
      const account = (await billingAccountRef(db, uid).get()).data() ?? {};
      const current = resolveEntitlement(account, at.getTime());
      res.json({ planId: current.planId, planSource: current.source });
      return;
    }
    const actor = currentUser(res);
    const action = planId === null ? 'revoke_plan' : 'grant_plan';
    // Os meses do anual já iniciados fecham sob a concessão anterior (#111):
    // conceder, trocar ou revogar não muda o que já começou.
    await creditDueAnnualMonths(db, uid, at);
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
        tx.create(auditRef, {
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

  /**
   * Reembolso pelo CDC (art. 49), só pela equipe: a primeira cobrança da
   * assinatura ou uma recarga, em até 7 dias corridos do pagamento. Reembolsa
   * na Stripe e já aplica a reversão (`reversePayment`); o `charge.refunded`
   * que chega depois não reverte de novo.
   */
  router.post('/admin/refunds', ...staff, async (req, res) => {
    const parsed = adminRefundRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequestError();
    const { uid, paymentIntentId, reason, requestId } = parsed.data;
    const payment = await readStripePayment(db, paymentIntentId);
    if (payment?.uid !== uid) throw paymentNotFoundError();
    if (payment.reversal !== null) throw paymentAlreadyReversedError();
    if (!payment.firstCharge) throw refundNotEligibleError();
    const at = now();
    if (at.getTime() - payment.paidAtMs > REFUND_WINDOW_MS) throw refundWindowExpiredError();

    const actor = currentUser(res);
    // Um reembolso por pagamento, mesmo com pedidos diferentes da equipe.
    await gateway.refundPayment(paymentIntentId, `refund:${paymentIntentId}`);
    await reversePayment(
      { db, gateway, now },
      { paymentIntentId, cause: 'refund', eventId: `refund-${requestId}` },
    );
    await db.doc(`adminAudit/refund-${requestId}`).set({
      action: 'refund',
      actorUid: actor.uid,
      actorRole: actor.role,
      targetUid: uid,
      paymentIntentId,
      kind: payment.kind,
      reason,
      createdAt: Timestamp.fromDate(at),
    });
    logger.info('billing.admin_refund', {
      actorUid: actor.uid,
      targetUid: uid,
      kind: payment.kind,
    });
    const planId: unknown = (await billingAccountRef(db, uid).get()).get('planId');
    res.json({ refunded: true, planId: typeof planId === 'string' ? planId : 'free' });
  });

  return router;
}
