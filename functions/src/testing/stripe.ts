import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import type Stripe from 'stripe';
import type { StripeGateway } from '../payments/gateway';

/** Preços falsos cadastrados nos planos de teste (`plans/{planId}.stripePriceIds`). */
export const TEST_PRICES = {
  plus: { month: 'price_plus_month', year: 'price_plus_year' },
  pro: { month: 'price_pro_month', year: 'price_pro_year' },
} as const;

const PLAN_BASE = {
  maxTokens: 1024,
  contextTokens: 4000,
  models: { gpt: 'm-gpt' },
  accumulation: { validityMonths: 3, capMultiplier: 2 },
};

/**
 * Planos pagos com os preços falsos da Stripe. Franquia em nano-USD com fator
 * 1000 (1 nUSD = 1 microponto): Plus 5.000 pontos e Pro 16.000 pontos.
 */
export async function seedPaidPlans(db: Firestore): Promise<void> {
  await db.doc('plans/plus').set({
    ...PLAN_BASE,
    allowanceNanoUsd: 5_000_000_000,
    stripePriceIds: TEST_PRICES.plus,
  });
  await db.doc('plans/pro').set({
    ...PLAN_BASE,
    allowanceNanoUsd: 16_000_000_000,
    stripePriceIds: TEST_PRICES.pro,
  });
}

export async function seedProfile(db: Firestore, uid: string, planId?: string): Promise<void> {
  await db.doc(`users/${uid}`).set({
    termsVersion: 'v1',
    privacyVersion: 'v1',
    termsAcceptedAt: Timestamp.now(),
    ...(planId ? { planId } : {}),
  });
}

export interface FakeSubscriptionInput {
  id?: string;
  uid: string | null;
  customer?: string;
  status?: string;
  priceId?: string;
  /** Início do período, em segundos. */
  start: number;
  /** Fim do período, em segundos (padrão: 30 dias depois). */
  end?: number;
  cancelAtPeriodEnd?: boolean;
}

/** Assinatura no formato da API da Stripe, só com os campos que o app lê. */
export function fakeSubscription({
  id = 'sub_1',
  uid,
  customer = 'cus_1',
  status = 'active',
  priceId = TEST_PRICES.plus.month,
  start,
  end = start + 30 * 86_400,
  cancelAtPeriodEnd = false,
}: FakeSubscriptionInput): Stripe.Subscription {
  return {
    id,
    object: 'subscription',
    customer,
    status,
    cancel_at_period_end: cancelAtPeriodEnd,
    cancel_at: null,
    schedule: null,
    metadata: uid ? { uid } : {},
    items: {
      object: 'list',
      data: [{ price: { id: priceId }, current_period_start: start, current_period_end: end }],
    },
  } as unknown as Stripe.Subscription;
}

export interface FakeInvoiceInput {
  id?: string;
  subscription?: string;
  uid: string | null;
  priceId?: string;
  start: number;
  end?: number;
  /** `subscription_create` na primeira cobrança; `subscription_cycle` na renovação. */
  billingReason?: string;
  amountPaid?: number;
  /** Pagamento, em segundos (`status_transitions.paid_at`). */
  paidAt?: number | null;
}

export function fakeInvoice({
  id = 'in_1',
  subscription = 'sub_1',
  uid,
  priceId = TEST_PRICES.plus.month,
  start,
  end = start + 30 * 86_400,
  billingReason = 'subscription_create',
  amountPaid = 3000,
  paidAt = null,
}: FakeInvoiceInput): Stripe.Invoice {
  return {
    id,
    object: 'invoice',
    customer: 'cus_1',
    billing_reason: billingReason,
    amount_paid: amountPaid,
    currency: 'brl',
    status_transitions: { paid_at: paidAt },
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription, metadata: uid ? { uid } : {} },
    },
    lines: {
      object: 'list',
      data: [
        {
          period: { start, end },
          pricing: { type: 'price_details', price_details: { price: priceId } },
        },
      ],
    },
  } as unknown as Stripe.Invoice;
}

export interface FakeTopUpSessionInput {
  id?: string;
  uid: string;
  amountBrlCents?: number;
  paymentStatus?: 'paid' | 'unpaid' | 'no_payment_required';
  conversionRateId?: string | null;
  paymentIntent?: string;
}

/** Sessão de checkout de recarga (`mode: payment`), só com os campos que o app lê. */
export function fakeTopUpSession({
  id = 'cs_topup',
  uid,
  amountBrlCents = 2500,
  paymentStatus = 'paid',
  conversionRateId = 'rate-brl-40',
  paymentIntent = 'pi_topup',
}: FakeTopUpSessionInput): Stripe.Checkout.Session {
  return {
    id,
    object: 'checkout.session',
    mode: 'payment',
    payment_status: paymentStatus,
    amount_total: amountBrlCents,
    currency: 'brl',
    client_reference_id: uid,
    customer: 'cus_1',
    payment_intent: paymentIntent,
    subscription: null,
    metadata: {
      uid,
      kind: 'top_up',
      ...(conversionRateId === null ? {} : { conversionRateId }),
    },
  } as unknown as Stripe.Checkout.Session;
}

/** Cobrança reembolsada (`charge.refunded`); `refunded: false` é reembolso parcial. */
export function fakeCharge(paymentIntent: string, refunded = true): Stripe.Charge {
  return {
    id: `ch_${paymentIntent}`,
    object: 'charge',
    payment_intent: paymentIntent,
    refunded,
  } as unknown as Stripe.Charge;
}

/** Contestação aberta (`charge.dispute.created`). */
export function fakeDispute(paymentIntent: string): Stripe.Dispute {
  return {
    id: `dp_${paymentIntent}`,
    object: 'dispute',
    payment_intent: paymentIntent,
  } as unknown as Stripe.Dispute;
}

export function fakeEvent(
  id: string,
  type: string,
  created: number,
  object: unknown,
): Stripe.Event {
  return { id, object: 'event', type, created, data: { object } } as unknown as Stripe.Event;
}

export interface FakeGateway extends StripeGateway {
  calls: [string, ...unknown[]][];
  /** Pagamento de cada fatura, devolvido por `invoicePaymentIntent`. */
  invoicePayments: Map<string, string>;
  /** Dono de cada pagamento, devolvido por `paymentIntentOwner` (padrão: sem dono). */
  paymentOwners: Map<string, { customerId: string | null; uid: string | null }>;
  /** Assinaturas devolvidas por `retrieveSubscription`, pelo id. */
  subscriptions: Map<string, Stripe.Subscription>;
}

/** Gateway falso: nunca chama a Stripe; grava as chamadas. */
export function fakeGateway(): FakeGateway {
  const calls: [string, ...unknown[]][] = [];
  const subscriptions = new Map<string, Stripe.Subscription>();
  const invoicePayments = new Map<string, string>();
  const paymentOwners = new Map<string, { customerId: string | null; uid: string | null }>();
  let sessions = 0;
  return {
    calls,
    subscriptions,
    invoicePayments,
    paymentOwners,
    retrieveSubscription(subscriptionId) {
      calls.push(['retrieveSubscription', subscriptionId]);
      const found = subscriptions.get(subscriptionId);
      return found ? Promise.resolve(found) : Promise.reject(new Error('assinatura inexistente'));
    },
    createCustomer(uid, idempotencyKey) {
      calls.push(['createCustomer', uid, idempotencyKey]);
      return Promise.resolve({ id: `cus_${uid}` });
    },
    createCheckoutSession(params, idempotencyKey) {
      calls.push(['createCheckoutSession', params, idempotencyKey]);
      sessions += 1;
      const id = `cs_${String(sessions)}`;
      return Promise.resolve({ id, url: `https://checkout.test/${id}` });
    },
    scheduleChangeAtRenewal(subscriptionId, next) {
      calls.push(['scheduleChangeAtRenewal', subscriptionId, next]);
      return Promise.resolve();
    },
    clearScheduledChange(subscriptionId) {
      calls.push(['clearScheduledChange', subscriptionId]);
      return Promise.resolve();
    },
    setCancelAtPeriodEnd(subscriptionId, cancel) {
      calls.push(['setCancelAtPeriodEnd', subscriptionId, cancel]);
      return Promise.resolve();
    },
    cancelSubscriptionNow(subscriptionId) {
      calls.push(['cancelSubscriptionNow', subscriptionId]);
      return Promise.resolve();
    },
    createPortalSession(customerId, returnUrl) {
      calls.push(['createPortalSession', customerId, returnUrl]);
      return Promise.resolve({ url: 'https://portal.test' });
    },
    invoicePaymentIntent(invoiceId) {
      calls.push(['invoicePaymentIntent', invoiceId]);
      return Promise.resolve(invoicePayments.get(invoiceId) ?? null);
    },
    paymentIntentOwner(paymentIntentId) {
      calls.push(['paymentIntentOwner', paymentIntentId]);
      return Promise.resolve(paymentOwners.get(paymentIntentId) ?? { customerId: null, uid: null });
    },
    refundPayment(paymentIntentId, idempotencyKey) {
      calls.push(['refundPayment', paymentIntentId, idempotencyKey]);
      return Promise.resolve();
    },
  };
}
