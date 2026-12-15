import type { Firestore } from 'firebase-admin/firestore';
import {
  estimateContextTokens,
  summarizeBalance,
  type FreeModelsReason,
  type PlanId,
} from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { readCurrentConversionRate } from '../billing/conversion-rate';
import { worstCaseNanoUsd } from '../billing/worst-case';
import { readWalletInTransaction, type Wallet } from '../billing/wallet';
import {
  listModels,
  modelPrice,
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
 * - `free_quota`: assinante cujo saldo pago não cobre a menor mensagem do
 *   plano. Valem os modelos do Free; `reason` diz se a sobra paga ainda cobre
 *   um deles (`paid_leftover`) ou se só resta a cota diária (`free_quota`).
 * - `unknown`: assinante com `plans/free` ilegível. Valem os do plano, e a
 *   cota não entra (a reserva falha fechado se o saldo pago não cobrir).
 */
export type ActiveModels =
  | { mode: 'plan'; models: Plan['models'] }
  | { mode: 'free_quota'; models: Plan['models']; free: Plan; reason: FreeModelsReason }
  | { mode: 'unknown'; models: Plan['models'] };

/**
 * Decisão da Bússola (#92, opção A, corrigida na revisão): o assinante passa
 * aos modelos do Free quando o saldo pago (plano mais recarga) não cobre o
 * pior caso da menor mensagem no modelo mais barato do próprio plano, com o
 * `max_tokens` do plano. A sobra paga segue nos modelos do Free até ficar
 * abaixo do pior caso deles, e então entra a cota diária (bloco 2). Com
 * crédito do plano ou recarga, volta aos modelos do plano. No Free, valem
 * sempre os do plano.
 */
export async function resolveActiveModels(
  db: Firestore,
  {
    uid,
    planId,
    plan,
    now,
    catalog,
  }: {
    uid: string;
    planId: PlanId;
    plan: Plan;
    /** Instante do saldo: pacote vencido até ele não conta (#91). */
    now: Date;
    /** Modelos, fator e carteira já lidos por quem chama (o `GET /catalog`), sem reler. */
    catalog?: { models: readonly CatalogEntry[]; pointsPerUsd: number; wallet: Wallet };
  },
): Promise<ActiveModels> {
  if (planId === 'free') return { mode: 'plan', models: plan.models };
  let free: Plan;
  try {
    free = await readPlan(db, 'free');
  } catch {
    return { mode: 'unknown', models: plan.models };
  }
  const [entries, { wallet, pointsPerUsd }] = await Promise.all([
    catalog?.models ?? listModels(db),
    catalog ??
      db.runTransaction(
        async (tx) => ({
          wallet: await readWalletInTransaction(tx, db, uid),
          pointsPerUsd: (await readCurrentConversionRate(tx, db)).pointsPerUsd,
        }),
        { readOnly: true },
      ),
  ]);
  const paid = paidAvailableMicropoints(wallet, now);
  const planMinimum = minimumMessageMicropoints(entries, plan, pointsPerUsd);
  if (planMinimum !== null && paid < planMinimum) {
    const freeMinimum = minimumMessageMicropoints(entries, free, pointsPerUsd);
    const reason = freeMinimum !== null && paid >= freeMinimum ? 'paid_leftover' : 'free_quota';
    return { mode: 'free_quota', models: free.models, free, reason };
  }
  return { mode: 'plan', models: plan.models };
}

/**
 * Saldo pago disponível do gatilho (#91 com #92): o mesmo `summarizeBalance`
 * da tela, sem a cota do Free (que só paga modelos do Free). Desconta o
 * reservado e o pacote vencido ainda sem baixa.
 */
function paidAvailableMicropoints(wallet: Wallet, now: Date): number {
  const paidOnly: Wallet = { ...wallet };
  delete paidOnly.freeQuotaMicropoints;
  return summarizeBalance(paidOnly, now.getTime()).availableMicropoints;
}

/** A menor mensagem possível: um caractere (#92). */
const MINIMUM_INPUT_TOKENS = estimateContextTokens(['.']);

/**
 * Pior caso da menor mensagem no modelo mais barato do plano, com o
 * `max_tokens` dele, em micropontos; `null` sem modelo visível no plano.
 */
export function minimumMessageMicropoints(
  entries: readonly CatalogEntry[],
  plan: Pick<Plan, 'models' | 'maxTokens'>,
  pointsPerUsd: number,
): number | null {
  const ids = planModelIds(plan);
  const costs = entries
    .filter((entry) => ids.includes(entry.id))
    .map((entry) =>
      nanoUsdToMicropoints(
        worstCaseNanoUsd({
          inputTokens: MINIMUM_INPUT_TOKENS,
          maxTokens: plan.maxTokens,
          models: [modelPrice(entry)],
        }),
        pointsPerUsd,
      ),
    );
  return costs.length === 0 ? null : Math.min(...costs);
}

/**
 * Limites que valem no envio e no catálogo (#92, decisão da Bússola): no
 * conjunto do Free, com a sobra paga ou com a cota diária, valem o
 * `maxTokens` e o `contextTokens` do Free. Fora dele, os do próprio plano.
 */
export function effectivePlan(plan: Plan, active: ActiveModels): Plan {
  if (active.mode !== 'free_quota') return plan;
  return { ...plan, maxTokens: active.free.maxTokens, contextTokens: active.free.contextTokens };
}

/** Ids do conjunto ativo, na ordem das marcas. */
export function activeModelIds(active: ActiveModels): string[] {
  return planModelIds(active);
}
