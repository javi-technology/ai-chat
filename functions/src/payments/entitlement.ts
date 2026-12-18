import type { PlanId } from '@ai-chat/shared';

/** Plano pago: o que a assinatura e a concessão manual podem dar. */
export type PaidPlanId = Exclude<PlanId, 'free'>;

export type BillingInterval = 'month' | 'year';

/** Status da assinatura na Stripe (`Subscription.status`). */
export type StripeSubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'unpaid'
  | 'canceled'
  | 'incomplete'
  | 'incomplete_expired'
  | 'paused';

/** Estado da assinatura Stripe guardado em `billingAccounts/{uid}.stripe`. */
export interface StripeState {
  subscriptionId: string;
  status: StripeSubscriptionStatus;
  /** Plano do preço vigente; `null` quando o preço não é de nenhum plano. */
  planId: PaidPlanId | null;
  interval: BillingInterval | null;
  currentPeriodStartMs: number | null;
  currentPeriodEndMs: number | null;
  /** Cancelamento pedido: vale só na renovação (bloco 5). */
  cancelAtPeriodEnd: boolean;
  /** Início da falha de pagamento (primeiro `past_due`); conta a carência. */
  pastDueSinceMs: number | null;
}

/** Concessão manual do suporte (#10); `endsAtMs: null` não vence. */
export interface ManualGrant {
  planId: PaidPlanId;
  endsAtMs: number | null;
}

export interface BillingAccountState {
  stripe?: StripeState;
  manualGrant?: ManualGrant;
}

export interface Entitlement {
  planId: PlanId;
  source: 'stripe' | 'manual' | 'free';
  /** Próximo instante em que o plano pode mudar sem evento da Stripe. */
  reviewAtMs: number | null;
}

/** Carência da falha de pagamento (bloco 5): 7 dias corridos. */
export const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

const FREE: Entitlement = { planId: 'free', source: 'free', reviewAtMs: null };

function fromStripe(state: StripeState, nowMs: number): Entitlement {
  if (state.planId === null) return FREE;
  const planId = state.planId;
  switch (state.status) {
    case 'active':
    case 'trialing': {
      if (!state.cancelAtPeriodEnd) return { planId, source: 'stripe', reviewAtMs: null };
      const end = state.currentPeriodEndMs;
      if (end === null || end <= nowMs) return FREE;
      return { planId, source: 'stripe', reviewAtMs: end };
    }
    case 'past_due':
    case 'unpaid': {
      if (state.pastDueSinceMs === null) return FREE;
      const graceEnd = state.pastDueSinceMs + GRACE_PERIOD_MS;
      return graceEnd > nowMs ? { planId, source: 'stripe', reviewAtMs: graceEnd } : FREE;
    }
    default:
      return FREE;
  }
}

/**
 * Plano efetivo da conta. A concessão manual vigente tem precedência; sem
 * ela vale a assinatura Stripe: ativa dá o plano, cancelada dá acesso até o
 * fim do período pago e `past_due` tem 7 dias de carência antes do Free.
 */
export function resolveEntitlement(account: BillingAccountState, nowMs: number): Entitlement {
  const grant = account.manualGrant;
  if (grant && (grant.endsAtMs === null || grant.endsAtMs > nowMs)) {
    return { planId: grant.planId, source: 'manual', reviewAtMs: grant.endsAtMs };
  }
  return account.stripe ? fromStripe(account.stripe, nowMs) : FREE;
}
