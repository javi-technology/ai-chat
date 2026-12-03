import type { Firestore } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { creditAllowance } from '../billing/credits';
import { allowancePeriodId } from '../billing/period';
import type { Plan } from '../catalog/catalog';

/**
 * Credita a franquia do período (diária no Free, mensal nos pagos), só o que
 * falta para completá-la (bloco 2). Idempotente por período.
 */
export async function ensureAllowance(
  db: Firestore,
  uid: string,
  planId: PlanId,
  plan: Plan,
  now: Date,
): Promise<void> {
  await creditAllowance(db, {
    uid,
    periodId: allowancePeriodId(planId, now),
    allowanceNanoUsd: plan.allowanceNanoUsd,
  });
}
