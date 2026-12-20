import type { Firestore } from 'firebase-admin/firestore';
import { creditAllowance } from '../billing/credits';
import type { PaymentReference } from '../billing/ledger';
import { saoPauloDate } from '../billing/period';
import { readPlan } from '../catalog/catalog';
import type { PaidPlanId } from './entitlement';

export interface PlanMonthInput {
  uid: string;
  subscriptionId: string;
  planId: PaidPlanId;
  /** Início do mês do ciclo pago (no mensal, o início do período da fatura). */
  monthStartMs: number;
  reference: PaymentReference;
  now: Date;
  /** Início da validade do pacote (padrão: `now`); ver `AllowanceInput.lotStartMs`. */
  lotStartMs?: number;
}

/** Id do pacote do mês do ciclo: `<assinatura>-<início do mês do ciclo>`. */
export function planMonthLotId(subscriptionId: string, monthStartMs: number): string {
  return `${subscriptionId}-${saoPauloDate(monthStartMs)}`;
}

/**
 * Pacote de franquia de um mês pago pela Stripe (#10): id
 * `allowance-<assinatura>-<início do mês do ciclo>`, com a fatura e o evento
 * no lançamento. Idempotente pelo id: o mesmo mês creditado duas vezes
 * (eventos repetidos ou requisições concorrentes na revisão sob demanda) entra uma vez.
 */
export async function creditPlanMonth(db: Firestore, input: PlanMonthInput): Promise<void> {
  const plan = await readPlan(db, input.planId);
  await creditAllowance(db, {
    uid: input.uid,
    periodId: planMonthLotId(input.subscriptionId, input.monthStartMs),
    allowanceNanoUsd: plan.allowanceNanoUsd,
    accumulation: plan.accumulation,
    now: input.now,
    reference: input.reference,
    ...(input.lotStartMs === undefined ? {} : { lotStartMs: input.lotStartMs }),
  });
}
