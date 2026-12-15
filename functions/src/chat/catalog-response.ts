import { logger } from 'firebase-functions';
import { BRANDS, type BalanceSummary, type CatalogResponse, type PlanId } from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { acceptsImages, indicativeNanoUsd, type CatalogEntry, type Plan } from '../catalog/catalog';
import { safetyContextTokens } from '../safety/context-limit';
import { effectivePlan, type ActiveModels } from './active-models';

/**
 * Contexto efetivo: o menor entre o do plano, o do modelo (bloco 3) e o que
 * cabe no limite de 32 mil tokens da verificação de segurança (#57).
 */
export function effectiveContextTokens(plan: Plan, model: CatalogEntry): number {
  return Math.min(plan.contextTokens, model.contextTokens, safetyContextTokens(plan.maxTokens));
}

/**
 * Catálogo da tela (#92): uma entrada por marca, só com os modelos do
 * conjunto ativo (os do plano ou, para o assinante que zerou, os do Free), na
 * ordem de `BRANDS`, cada uma com o
 * custo indicativo da mensagem típica pelo fator vigente. Sem nome técnico;
 * a marca cujo modelo falta, é inválido ou está oculto fica de fora. O
 * resumo do saldo (#91) vai junto.
 */
export function buildCatalog(
  planId: PlanId,
  plan: Plan,
  models: readonly CatalogEntry[],
  pointsPerUsd: number,
  active: ActiveModels,
  balance: BalanceSummary,
): CatalogResponse {
  const byId = new Map(models.map((model) => [model.id, model]));
  const limits = effectivePlan(plan, active);
  return {
    planId,
    balance,
    freeModels: active.mode === 'free_quota' ? active.reason : null,
    models: BRANDS.flatMap((brand) => {
      const id = active.models[brand];
      if (id === undefined) return [];
      const model = byId.get(id);
      if (!model) {
        logger.warn('catalog.plan_model_unavailable', { planId, brand });
        return [];
      }
      return [
        {
          id,
          brand,
          indicativeMicropoints: nanoUsdToMicropoints(indicativeNanoUsd(model), pointsPerUsd),
          contextTokens: effectiveContextTokens(limits, model),
          acceptsImages: acceptsImages(model),
        },
      ];
    }),
  };
}
