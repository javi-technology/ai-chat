import type { Firestore } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { readCurrentConversionRate } from '../billing/conversion-rate';
import { shouldGrantFreeQuota } from '../billing/free-quota';
import { availableBalance, readWalletInTransaction } from '../billing/wallet';
import {
  indicativeNanoUsd,
  listModels,
  planModelIds,
  readPlan,
  type CatalogEntry,
  type Plan,
} from '../catalog/catalog';

/**
 * Modelos que o usuário pode usar agora (#92): os que o seletor mostra e os
 * únicos que o envio aceita.
 *
 * - `plan`: os do próprio plano.
 * - `free_quota`: assinante sem saldo do plano nem de recarga, só com a cota
 *   diária do Free. Valem os modelos do Free, os únicos que a cota paga.
 * - `unknown`: assinante com `plans/free` ilegível. Valem os do plano, e a
 *   cota não entra (a reserva falha fechado se o saldo pago não cobrir).
 */
export type ActiveModels =
  | { mode: 'plan'; models: Plan['models'] }
  | { mode: 'free_quota'; models: Plan['models']; free: Plan }
  | { mode: 'unknown'; models: Plan['models'] };

/**
 * Decisão da Bússola (#92, opção A): o assinante entra na cota do Free quando
 * o saldo pago (plano mais recarga) não cobre a mensagem típica do modelo do
 * Free mais barato, o mesmo gatilho da cota (bloco 2). Com crédito do plano ou
 * recarga, volta aos modelos do plano. No Free, valem sempre os do plano.
 */
export async function resolveActiveModels(
  db: Firestore,
  { uid, planId, plan }: { uid: string; planId: PlanId; plan: Plan },
): Promise<ActiveModels> {
  if (planId === 'free') return { mode: 'plan', models: plan.models };
  let free: Plan;
  try {
    free = await readPlan(db, 'free');
  } catch {
    return { mode: 'unknown', models: plan.models };
  }
  const [entries, { paid, pointsPerUsd }] = await Promise.all([
    listModels(db),
    db.runTransaction(
      async (tx) => {
        const wallet = await readWalletInTransaction(tx, db, uid);
        const rate = await readCurrentConversionRate(tx, db);
        return { paid: availableBalance(wallet), pointsPerUsd: rate.pointsPerUsd };
      },
      { readOnly: true },
    ),
  ]);
  const cheapest = cheapestTypicalMicropoints(entries, planModelIds(free), pointsPerUsd);
  if (cheapest !== null && shouldGrantFreeQuota(paid, cheapest)) {
    return { mode: 'free_quota', models: free.models, free };
  }
  return { mode: 'plan', models: plan.models };
}

/** Custo da mensagem típica no modelo mais barato entre `ids`; `null` sem nenhum visível. */
function cheapestTypicalMicropoints(
  entries: readonly CatalogEntry[],
  ids: readonly string[],
  pointsPerUsd: number,
): number | null {
  const costs = entries
    .filter((entry) => ids.includes(entry.id))
    .map((entry) => nanoUsdToMicropoints(indicativeNanoUsd(entry), pointsPerUsd));
  return costs.length === 0 ? null : Math.min(...costs);
}

/** Ids do conjunto ativo, na ordem das marcas. */
export function activeModelIds(active: ActiveModels): string[] {
  return planModelIds(active);
}
