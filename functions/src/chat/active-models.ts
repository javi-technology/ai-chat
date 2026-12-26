import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  BRANDS,
  estimateContextTokens,
  summarizeBalance,
  type Brand,
  type PlanId,
} from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { readCurrentConversionRate } from '../billing/conversion-rate';
import { worstCaseNanoUsd } from '../billing/worst-case';
import { readWalletInTransaction, type Wallet } from '../billing/wallet';
import { listModels, modelPrice, readPlan, type CatalogEntry, type Plan } from '../catalog/catalog';

/** Modelo liberado para o usuário, na marca em que aparece no seletor. */
export interface ActiveModel {
  brand: Brand;
  id: string;
}

/**
 * Modelos que o usuário pode usar agora: os que o seletor mostra e os únicos
 * que o envio aceita. Sem repetir modelo na mesma marca; os do próprio plano
 * vêm antes dos inferiores.
 *
 * - `plan`: os do próprio plano e dos planos inferiores (#102), pagos pelo
 *   saldo do plano e com os limites dele.
 * - `free_quota`: assinante cujo saldo pago não cobre nenhuma mensagem de
 *   nenhum modelo acessível. Valem só os modelos e os limites do Free.
 * - `unknown`: assinante com `plans/free` ilegível. Valem os demais modelos
 *   acessíveis, e a cota não entra (a reserva falha fechado se o saldo pago
 *   não cobrir).
 */
export type ActiveModels =
  | { mode: 'plan'; models: readonly ActiveModel[] }
  | { mode: 'free_quota'; models: readonly ActiveModel[]; free: Plan }
  | { mode: 'unknown'; models: readonly ActiveModel[] };

/** Planos abaixo de cada um, do mais alto para o mais baixo (#102). */
const LOWER_PLANS: Record<PlanId, readonly PlanId[]> = {
  free: [],
  plus: ['free'],
  pro: ['plus', 'free'],
};

/** Plano inferior; ilegível, `null`: os modelos dele ficam de fora, sem derrubar o chat. */
async function readLowerPlan(db: Firestore, planId: PlanId): Promise<Plan | null> {
  try {
    return await readPlan(db, planId);
  } catch {
    logger.warn('catalog.lower_plan_unavailable', { planId });
    return null;
  }
}

/** Modelos dos planos por marca, sem repetir o mesmo modelo dentro dela. */
export function planModels(plans: readonly Plan[]): ActiveModel[] {
  return BRANDS.flatMap((brand) => {
    const ids = plans.map((plan) => plan.models[brand]).filter((id) => id !== undefined);
    return [...new Set(ids)].map((id) => ({ brand, id }));
  });
}

/**
 * Modelos acessíveis (#102): o assinante escolhe entre os do próprio plano e
 * os dos planos inferiores, sem rebaixamento automático. Só quando o saldo
 * pago (plano mais recarga) não cobre o pior caso da menor mensagem no mais
 * barato deles, com o `max_tokens` do plano, valem apenas os modelos do Free,
 * onde entra a cota diária (bloco 2). Com crédito do plano ou recarga, volta o
 * conjunto inteiro. No Free, valem sempre os do plano.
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
  if (planId === 'free') return { mode: 'plan', models: planModels([plan]) };
  const lower = await Promise.all(LOWER_PLANS[planId].map((id) => readLowerPlan(db, id)));
  const models = planModels([plan, ...lower.filter((item) => item !== null)]);
  // O Free é sempre o último dos inferiores.
  const free = lower.at(-1) ?? null;
  if (free === null) return { mode: 'unknown', models };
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
  const minimum = minimumMessageMicropoints(entries, models, plan.maxTokens, pointsPerUsd);
  if (minimum !== null && paidAvailableMicropoints(wallet, now) < minimum) {
    return { mode: 'free_quota', models: planModels([free]), free };
  }
  return { mode: 'plan', models };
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
 * Pior caso da menor mensagem no mais barato dos modelos, com o `max_tokens`
 * dado, em micropontos; `null` sem modelo visível.
 */
export function minimumMessageMicropoints(
  entries: readonly CatalogEntry[],
  models: readonly ActiveModel[],
  maxTokens: number,
  pointsPerUsd: number,
): number | null {
  const ids = new Set(models.map((model) => model.id));
  const costs = entries
    .filter((entry) => ids.has(entry.id))
    .map((entry) =>
      nanoUsdToMicropoints(
        worstCaseNanoUsd({
          inputTokens: MINIMUM_INPUT_TOKENS,
          maxTokens,
          models: [modelPrice(entry)],
        }),
        pointsPerUsd,
      ),
    );
  return costs.length === 0 ? null : Math.min(...costs);
}

/**
 * Limites que valem no envio e no catálogo: com a cota diária, o `maxTokens` e
 * o `contextTokens` do Free. Fora dela, os do plano do assinante, também nos
 * modelos de planos inferiores (#102).
 */
export function effectivePlan(plan: Plan, active: ActiveModels): Plan {
  if (active.mode !== 'free_quota') return plan;
  return { ...plan, maxTokens: active.free.maxTokens, contextTokens: active.free.contextTokens };
}

/** Ids liberados no envio. */
export function activeModelIds(active: ActiveModels): string[] {
  return active.models.map((model) => model.id);
}
