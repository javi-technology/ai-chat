import type { Firestore } from 'firebase-admin/firestore';
import { readPlan } from '../catalog/catalog';
import type { BillingInterval, PaidPlanId } from './entitlement';
import type { PriceCatalog } from './stripe-mapper';

export const PAID_PLANS: readonly PaidPlanId[] = ['plus', 'pro'];

/**
 * Preços da Stripe dos planos pagos (`plans/{planId}.stripePriceIds`).
 * Plano ilegível falha fechado (`503 PLAN_UNAVAILABLE`): o webhook devolve
 * erro e a Stripe entrega de novo.
 */
export async function readPriceCatalog(db: Firestore): Promise<PriceCatalog> {
  const catalog = new Map<string, { planId: PaidPlanId; interval: BillingInterval }>();
  for (const planId of PAID_PLANS) {
    const { stripePriceIds } = await readPlan(db, planId);
    for (const interval of ['month', 'year'] as const) {
      const priceId = stripePriceIds?.[interval];
      if (priceId) catalog.set(priceId, { planId, interval });
    }
  }
  return catalog;
}
