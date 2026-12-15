import type { Firestore } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { creditAllowance } from '../billing/credits';
import { grantFreeQuota } from '../billing/free-quota';
import { allowancePeriodId } from '../billing/period';
import type { ReservationInput } from '../billing/reservation';
import { listModels, readPlan, type CatalogEntry, type Plan } from '../catalog/catalog';

/**
 * Credita a franquia do período (diária no Free, mensal nos pagos) como
 * pacote com validade e dá baixa nos vencidos (#91). Idempotente por período.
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
    accumulation: plan.accumulation,
    now,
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
    model,
    worstCaseFor,
    now,
  }: {
    uid: string;
    planId: PlanId;
    model: CatalogEntry;
    /**
     * Pior caso desta mensagem num modelo do Free; `null` quando ele não pode
     * recebê-la (imagem sem visão nem conversão, #83/#85).
     */
    worstCaseFor: (entry: CatalogEntry) => Promise<number | null>;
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
  const candidates = await Promise.all(
    (await listModels(db))
      .filter((entry) => free.tiers.includes(entry.tier))
      .map(async (entry) => ({ modelId: entry.id, worstCaseNanoUsd: await worstCaseFor(entry) })),
  );
  const alternatives = candidates.filter(
    (a): a is { modelId: string; worstCaseNanoUsd: number } => a.worstCaseNanoUsd !== null,
  );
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
