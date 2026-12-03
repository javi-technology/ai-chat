import { tierSchema, type CatalogResponse, type PlanId } from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { indicativeNanoUsd, type CatalogEntry, type Plan } from '../catalog/catalog';

/** Contexto efetivo: o menor entre o do plano e o do modelo (bloco 3). */
export function effectiveContextTokens(plan: Plan, model: CatalogEntry): number {
  return Math.min(plan.contextTokens, model.contextTokens);
}

/**
 * Catálogo da tela: as quatro faixas em ordem, cada modelo com o custo
 * indicativo da mensagem típica pelo fator vigente, do mais barato ao mais
 * caro. Faixas fora do plano vêm com `available: false` (a tela mostra o
 * motivo).
 */
export function buildCatalog(
  planId: PlanId,
  plan: Plan,
  models: readonly CatalogEntry[],
  pointsPerUsd: number,
): CatalogResponse {
  return {
    planId,
    tiers: tierSchema.options.map((tier) => ({
      tier,
      available: plan.tiers.includes(tier),
      models: models
        .filter((model) => model.tier === tier)
        .map((model) => ({
          id: model.id,
          name: model.name,
          indicativeMicropoints: nanoUsdToMicropoints(indicativeNanoUsd(model), pointsPerUsd),
          contextTokens: effectiveContextTokens(plan, model),
        }))
        .sort(
          (a, b) =>
            a.indicativeMicropoints - b.indicativeMicropoints || a.name.localeCompare(b.name),
        ),
    })),
  };
}
