import type { Firestore } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { creditAllowance } from '../billing/credits';
import { grantFreeQuota } from '../billing/free-quota';
import { allowancePeriodId } from '../billing/period';
import type { ReservationInput } from '../billing/reservation';
import { worstCaseNanoUsd } from '../billing/worst-case';
import {
  acceptsImages,
  listModels,
  modelPrice,
  readPlan,
  type CatalogEntry,
  type Plan,
} from '../catalog/catalog';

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

/**
 * Assinante que zerou recebe a cota diária do Free (bloco 2), que só paga
 * modelos das faixas do Free. Concede quando o gatilho vale e devolve a regra
 * da cota para a reserva. No Free, nada muda; sem `plans/free` legível, só o
 * saldo pago vale.
 */
export async function ensureFreeQuota(
  db: Firestore,
  {
    uid,
    planId,
    plan,
    model,
    inputTokens,
    images = 0,
    now,
  }: {
    uid: string;
    planId: PlanId;
    plan: Plan;
    model: CatalogEntry;
    inputTokens: number;
    /** Imagens no contexto (#83): só modelos com visão servem de alternativa. */
    images?: number;
    now: Date;
  },
): Promise<ReservationInput['freeQuota']> {
  if (planId === 'free') return undefined;
  let free: Plan;
  try {
    free = await readPlan(db, 'free');
  } catch {
    // Sem como saber o que o Free cobre: nada de cota. A reserva segue só com
    // o saldo pago e, se ele não cobrir, responde 503 em vez de 402.
    return { modelAllowed: false, alternatives: [], eligibilityUnknown: true };
  }
  const alternatives = (await listModels(db))
    .filter((entry) => free.tiers.includes(entry.tier))
    .filter((entry) => images === 0 || acceptsImages(entry))
    .map((entry) => ({
      modelId: entry.id,
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: plan.maxTokens,
        models: [modelPrice(entry)],
        images,
      }),
    }));
  const cheapest =
    alternatives.length === 0 ? null : Math.min(...alternatives.map((a) => a.worstCaseNanoUsd));
  const periodId = allowancePeriodId('free', now);
  await grantFreeQuota(db, {
    uid,
    periodId,
    allowanceNanoUsd: free.allowanceNanoUsd,
    cheapestFreeWorstCaseNanoUsd: cheapest,
  });
  return { modelAllowed: free.tiers.includes(model.tier), alternatives };
}
