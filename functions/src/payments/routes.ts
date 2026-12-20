import { Router, type Request } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import type Stripe from 'stripe';
import {
  changePlanRequestSchema,
  checkoutRequestSchema,
  PLAN_DEFINITIONS,
  portalRequestSchema,
  TOP_UP_MAX_BRL_CENTS,
  TOP_UP_MIN_BRL_CENTS,
  type BillingStatus,
  type CheckoutResponse,
} from '@ai-chat/shared';
import { detectAutomation } from '../abuse/rate-limit';
import { requireAiChatUser, type ReviewAccount } from '../account/require-user';
import { currentUser, type VerifyIdToken } from '../auth/authenticate';
import { readCurrentTopUpRate } from '../billing/conversion-rate';
import { readPlan } from '../catalog/catalog';
import {
  alreadySubscribedError,
  billingDisabledError,
  invalidRequestError,
  noSubscriptionError,
  priceUnavailableError,
  subscriptionCancelingError,
  topUpAmountOutOfRangeError,
} from '../errors';
import {
  billingAccountRef,
  blocksNewCheckout,
  updateAccount,
  type BillingAccount,
} from './accounts';
import { GRACE_PERIOD_MS, resolveEntitlement, type StripeState } from './entitlement';
import type { StripeGateway } from './gateway';
import { PAID_PLANS } from './prices';

export interface BillingRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
  gateway: StripeGateway;
  /** `BILLING_ENABLED`: desligada, nada é vendido nem alterado na Stripe. */
  billingEnabled: () => boolean;
  /** Origem do site, para os retornos do checkout e do portal. */
  appBaseUrl: string;
  /** Revisão sob demanda da conta (#111), antes de cada rota de cobrança. */
  reviewAccount: ReviewAccount;
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function subscriptionView(account: BillingAccount): BillingStatus['subscription'] {
  const stripe = account.stripe;
  if (!stripe) return null;
  const failing = stripe.status === 'past_due' || stripe.status === 'unpaid';
  return {
    planId: stripe.planId,
    interval: stripe.interval,
    status: stripe.status,
    cancelAtPeriodEnd: stripe.cancelAtPeriodEnd,
    currentPeriodEnd: iso(stripe.currentPeriodEndMs),
    graceEndsAt:
      failing && stripe.pastDueSinceMs !== null
        ? iso(stripe.pastDueSinceMs + GRACE_PERIOD_MS)
        : null,
    scheduledChange: account.scheduledChange ?? null,
  };
}

/** Assinatura que dá para trocar ou cancelar: em vigor na Stripe. */
function activeSubscription(account: BillingAccount): StripeState {
  if (!blocksNewCheckout(account.stripe) || !account.stripe) throw noSubscriptionError();
  return account.stripe;
}

/**
 * Rotas de cobrança do usuário (#10): status, checkout (assinatura e
 * recarga), troca de plano e cancelamento (valem na renovação) e o portal da
 * Stripe para trocar o cartão. Exigem perfil, mas não o telefone do Free.
 */
export function billingRoutes({
  db,
  verifyIdToken,
  now,
  gateway,
  billingEnabled,
  appBaseUrl,
  reviewAccount,
}: BillingRoutesDeps): Router {
  const router = Router();
  const user = [
    ...requireAiChatUser({ db, verifyIdToken, requirePhone: false, reviewAccount }),
    detectAutomation({ db, now }),
  ];
  const enabled = () => {
    if (!billingEnabled()) throw billingDisabledError();
  };

  async function status(uid: string): Promise<BillingStatus> {
    const account = ((await billingAccountRef(db, uid).get()).data() ?? {}) as BillingAccount;
    const entitlement = resolveEntitlement(account, now().getTime());
    const plans = [];
    for (const planId of PAID_PLANS) {
      const plan = await readPlan(db, planId);
      plans.push({
        planId,
        label: plan.label,
        priceBrlCents: plan.priceBrlCents,
        annualPriceBrlCents: plan.annualPriceBrlCents,
        allowancePoints: PLAN_DEFINITIONS[planId].allowancePoints,
      });
    }
    return {
      enabled: billingEnabled(),
      planId: entitlement.planId,
      planSource: entitlement.source,
      plans,
      subscription: subscriptionView(account),
    };
  }

  /** Cliente da Stripe do usuário; cria uma vez (chave de idempotência por uid). */
  async function customerOf(uid: string): Promise<string> {
    const existing: unknown = (await billingAccountRef(db, uid).get()).get('stripeCustomerId');
    if (typeof existing === 'string') return existing;
    const { id } = await gateway.createCustomer(uid, `customer:${uid}`);
    await db.runTransaction(async (tx) => {
      const ref = billingAccountRef(db, uid);
      const current: unknown = (await tx.get(ref)).get('stripeCustomerId');
      tx.set(db.doc(`stripeCustomers/${id}`), { uid });
      if (current === undefined) tx.set(ref, { stripeCustomerId: id }, { merge: true });
    });
    return id;
  }

  router.get('/billing', ...user, async (_req, res) => {
    res.json(await status(currentUser(res).uid));
  });

  router.post('/billing/checkout', ...user, async (req: Request, res) => {
    enabled();
    const parsed = checkoutRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequestError();
    const body = parsed.data;
    const { uid } = currentUser(res);
    // Origem só da lista do schema (#113): o Voltar de /planos volta para ela.
    const from = body.origin ? `&de=${body.origin}` : '';
    let params: Stripe.Checkout.SessionCreateParams;
    if (body.kind === 'subscription') {
      const account = ((await billingAccountRef(db, uid).get()).data() ?? {}) as BillingAccount;
      if (blocksNewCheckout(account.stripe)) throw alreadySubscribedError();
      const priceId = (await readPlan(db, body.planId)).stripePriceIds?.[body.interval];
      if (!priceId) throw priceUnavailableError();
      params = {
        mode: 'subscription',
        customer: await customerOf(uid),
        client_reference_id: uid,
        line_items: [{ price: priceId, quantity: 1 }],
        allowed_payment_method_types: ['card'],
        subscription_data: { metadata: { uid } },
        metadata: { uid, kind: 'subscription' },
        success_url: `${appBaseUrl}/planos?checkout=sucesso${from}`,
        cancel_url: `${appBaseUrl}/planos?checkout=cancelado${from}`,
        locale: 'pt-BR',
      };
    } else {
      if (
        body.amountBrlCents < TOP_UP_MIN_BRL_CENTS ||
        body.amountBrlCents > TOP_UP_MAX_BRL_CENTS
      ) {
        throw topUpAmountOutOfRangeError();
      }
      // A versão do fator vai no checkout: o crédito usa a que o usuário viu.
      const { conversionRateId } = await readCurrentTopUpRate(db);
      const metadata = { uid, kind: 'top_up', conversionRateId };
      params = {
        mode: 'payment',
        customer: await customerOf(uid),
        client_reference_id: uid,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'brl',
              unit_amount: body.amountBrlCents,
              product_data: { name: 'Recarga de pontos do javi-chat' },
            },
          },
        ],
        allowed_payment_method_types: ['card', 'pix'],
        payment_intent_data: { metadata },
        metadata,
        success_url: `${appBaseUrl}/planos?recarga=sucesso${from}`,
        cancel_url: `${appBaseUrl}/planos?recarga=cancelada${from}`,
        locale: 'pt-BR',
      };
    }
    const session = await gateway.createCheckoutSession(
      params,
      `checkout:${uid}:${body.requestId}`,
    );
    if (!session.url) throw priceUnavailableError();
    const response: CheckoutResponse = { url: session.url };
    res.json(response);
  });

  router.post('/billing/subscription/change', ...user, async (req, res) => {
    enabled();
    const parsed = changePlanRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequestError();
    const { planId, interval } = parsed.data;
    const { uid } = currentUser(res);
    const account = ((await billingAccountRef(db, uid).get()).data() ?? {}) as BillingAccount;
    const stripe = activeSubscription(account);
    if (stripe.cancelAtPeriodEnd) throw subscriptionCancelingError();
    const same = stripe.planId === planId && stripe.interval === interval;
    if (same) {
      await gateway.clearScheduledChange(stripe.subscriptionId);
    } else {
      const priceId = (await readPlan(db, planId)).stripePriceIds?.[interval];
      if (!priceId) throw priceUnavailableError();
      await gateway.scheduleChangeAtRenewal(stripe.subscriptionId, { priceId, interval });
    }
    await updateAccount(db, uid, now(), (current) => ({
      ...current,
      scheduledChange: same ? null : { planId, interval },
    }));
    res.json(await status(uid));
  });

  for (const [path, cancel] of [
    ['/billing/subscription/cancel', true],
    ['/billing/subscription/resume', false],
  ] as const) {
    router.post(path, ...user, async (_req, res) => {
      enabled();
      const { uid } = currentUser(res);
      const account = ((await billingAccountRef(db, uid).get()).data() ?? {}) as BillingAccount;
      const stripe = activeSubscription(account);
      await gateway.setCancelAtPeriodEnd(stripe.subscriptionId, cancel);
      // O webhook confirma; a conta já mostra o pedido. Cancelar desfaz a troca agendada.
      await updateAccount(db, uid, now(), (current) => ({
        ...current,
        ...(current.stripe ? { stripe: { ...current.stripe, cancelAtPeriodEnd: cancel } } : {}),
        ...(cancel ? { scheduledChange: null } : {}),
      }));
      res.json(await status(uid));
    });
  }

  router.post('/billing/portal', ...user, async (req: Request, res) => {
    enabled();
    const { uid } = currentUser(res);
    const customer: unknown = (await billingAccountRef(db, uid).get()).get('stripeCustomerId');
    if (typeof customer !== 'string') throw noSubscriptionError();
    // Origem só da lista do schema (#113); corpo ausente ou fora do formato fica sem origem.
    const origin = portalRequestSchema.safeParse(req.body).data?.origin;
    const from = origin ? `?de=${origin}` : '';
    res.json(await gateway.createPortalSession(customer, `${appBaseUrl}/planos${from}`));
  });

  return router;
}
