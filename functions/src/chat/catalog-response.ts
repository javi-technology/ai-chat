import {
  tierSchema,
  type BalanceSummary,
  type CatalogResponse,
  type PlanId,
} from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { acceptsImages, indicativeNanoUsd, type CatalogEntry, type Plan } from '../catalog/catalog';
import { safetyContextTokens } from '../safety/context-limit';

/**
 * Contexto efetivo: o menor entre o do plano, o do modelo (bloco 3) e o que
 * cabe no limite de 32 mil tokens da verificação de segurança (#57).
 */
export function effectiveContextTokens(plan: Plan, model: CatalogEntry): number {
  return Math.min(plan.contextTokens, model.contextTokens, safetyContextTokens(plan.maxTokens));
}

/**
 * Catálogo da tela: as quatro faixas em ordem, cada modelo com o custo
 * indicativo da mensagem típica pelo fator vigente, do mais barato ao mais
 * caro. Faixas fora do plano vêm com `available: false` (a tela mostra o
 * motivo). O resumo do saldo (#91) vai junto.
 */
export function buildCatalog(
  planId: PlanId,
  plan: Plan,
  models: readonly CatalogEntry[],
  pointsPerUsd: number,
  balance: BalanceSummary,
): CatalogResponse {
  return {
    planId,
    balance,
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
          acceptsImages: acceptsImages(model),
        }))
        .sort(
          (a, b) =>
            a.indicativeMicropoints - b.indicativeMicropoints || a.name.localeCompare(b.name),
        ),
    })),
  };
}
