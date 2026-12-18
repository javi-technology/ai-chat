import type { Firestore } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import type { PlanSource } from '../abuse/rate-limit-config';
import { creditAllowance } from '../billing/credits';
import { grantFreeQuota } from '../billing/free-quota';
import { allowancePeriodId } from '../billing/period';
import type { ReservationInput } from '../billing/reservation';
import { worstCaseNanoUsd } from '../billing/worst-case';
import { acceptsImages, listModels, modelPrice, type Plan } from '../catalog/catalog';
import { activeModelIds, effectivePlan, type ActiveModels } from './active-models';

/**
 * Credita a franquia do período (diária no Free, mensal nos pagos) como
 * pacote com validade e dá baixa nos vencidos (#91). Idempotente por período.
 * O assinante da Stripe recebe o pacote no pagamento de cada ciclo (#10, no
 * webhook), não por mês civil; o mês civil fica para a concessão manual.
 */
export async function ensureAllowance(
  db: Firestore,
  uid: string,
  planId: PlanId,
  plan: Plan,
  now: Date,
  source: PlanSource = planId === 'free' ? 'free' : 'manual',
): Promise<void> {
  if (source === 'stripe' && planId !== 'free') return;
  await creditAllowance(db, {
    uid,
    periodId: allowancePeriodId(planId, now),
    allowanceNanoUsd: plan.allowanceNanoUsd,
    accumulation: plan.accumulation,
    now,
  });
}

/**
 * Assinante que zerou recebe a cota diária do Free (bloco 2), que só paga os
 * modelos do Free. Só no modo `free_quota` do conjunto ativo (#92), em que o
 * envio já recusou modelo de fora dele: concede quando o gatilho vale e
 * devolve a regra da cota para a reserva. No modo `plan` a cota não entra;
 * sem `plans/free` legível (`unknown`), só o saldo pago vale.
 */
export async function ensureFreeQuota(
  db: Firestore,
  {
    uid,
    plan,
    active,
    inputTokens,
    images = 0,
    now,
  }: {
    uid: string;
    plan: Plan;
    active: ActiveModels;
    inputTokens: number;
    /** Imagens da mensagem atual (#105): só modelos com visão servem de alternativa. */
    images?: number;
    now: Date;
  },
): Promise<ReservationInput['freeQuota']> {
  if (active.mode === 'plan') return undefined;
  if (active.mode === 'unknown') {
    // Sem como saber o que o Free cobre: nada de cota. A reserva segue só com
    // o saldo pago e, se ele não cobrir, responde 503 em vez de 402.
    return { modelAllowed: false, alternatives: [], eligibilityUnknown: true };
  }
  const ids = activeModelIds(active);
  const alternatives = (await listModels(db))
    .filter((entry) => ids.includes(entry.id))
    .filter((entry) => images === 0 || acceptsImages(entry))
    .map((entry) => ({
      modelId: entry.id,
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: effectivePlan(plan, active).maxTokens,
        models: [modelPrice(entry)],
        images,
      }),
    }));
  const cheapest =
    alternatives.length === 0 ? null : Math.min(...alternatives.map((a) => a.worstCaseNanoUsd));
  await grantFreeQuota(db, {
    uid,
    periodId: allowancePeriodId('free', now),
    allowanceNanoUsd: active.free.allowanceNanoUsd,
    cheapestFreeWorstCaseNanoUsd: cheapest,
  });
  return { modelAllowed: true, alternatives };
}
