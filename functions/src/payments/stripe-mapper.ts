import type Stripe from 'stripe';
import type {
  BillingInterval,
  PaidPlanId,
  StripeState,
  StripeSubscriptionStatus,
} from './entitlement';

/** Preço da Stripe → plano e intervalo (`plans/{planId}.stripePriceIds`). */
export type PriceCatalog = ReadonlyMap<string, { planId: PaidPlanId; interval: BillingInterval }>;

const STATUSES: ReadonlySet<string> = new Set<StripeSubscriptionStatus>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'paused',
]);

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : value.id;
}

function uidOf(metadata: Stripe.Metadata | null | undefined): string | null {
  const uid = metadata?.['uid'];
  return typeof uid === 'string' && uid !== '' ? uid : null;
}

export type SubscriptionSnapshot = Omit<StripeState, 'pastDueSinceMs'> & {
  uid: string | null;
  customerId: string | null;
};

/**
 * Estado da assinatura que o entitlement usa. O plano vem do preço vigente;
 * preço fora do catálogo vira `planId: null` (sem plano). `cancel_at` agendado
 * conta como cancelamento na data marcada. Status desconhecido falha fechado
 * como cancelado.
 */
export function subscriptionSnapshot(
  subscription: Stripe.Subscription,
  prices: PriceCatalog,
): SubscriptionSnapshot {
  const item = subscription.items.data[0];
  const price = prices.get(idOf(item?.price) ?? '');
  const cancelAt = subscription.cancel_at;
  const periodEnd = typeof item?.current_period_end === 'number' ? item.current_period_end : null;
  return {
    uid: uidOf(subscription.metadata),
    customerId: idOf(subscription.customer),
    subscriptionId: subscription.id,
    status: STATUSES.has(subscription.status)
      ? (subscription.status as StripeSubscriptionStatus)
      : 'canceled',
    planId: price?.planId ?? null,
    interval: price?.interval ?? null,
    currentPeriodStartMs:
      typeof item?.current_period_start === 'number' ? item.current_period_start * 1000 : null,
    currentPeriodEndMs:
      typeof cancelAt === 'number' ? cancelAt * 1000 : periodEnd === null ? null : periodEnd * 1000,
    cancelAtPeriodEnd: subscription.cancel_at_period_end || typeof cancelAt === 'number',
  };
}

/** Ciclo pago por uma fatura de assinatura. */
export interface InvoiceCycle {
  invoiceId: string;
  subscriptionId: string;
  uid: string | null;
  planId: PaidPlanId;
  interval: BillingInterval;
  periodStartMs: number;
  periodEndMs: number;
}

/**
 * Ciclo da fatura: a assinatura (`parent.subscription_details`) e a primeira
 * linha com preço de plano, que dá o plano pago e o período. Fatura avulsa
 * ou sem preço de plano devolve `null`.
 */
export function invoiceCycle(invoice: Stripe.Invoice, prices: PriceCatalog): InvoiceCycle | null {
  const details = invoice.parent?.subscription_details;
  const subscriptionId = idOf(details?.subscription);
  if (!details || subscriptionId === null || !invoice.id) return null;
  for (const line of invoice.lines.data) {
    const price = prices.get(idOf(line.pricing?.price_details?.price) ?? '');
    if (!price) continue;
    return {
      invoiceId: invoice.id,
      subscriptionId,
      uid: uidOf(details.metadata),
      planId: price.planId,
      interval: price.interval,
      periodStartMs: line.period.start * 1000,
      periodEndMs: line.period.end * 1000,
    };
  }
  return null;
}
