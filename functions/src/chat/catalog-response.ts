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
 * Catálogo da tela: os modelos liberados (os do plano e dos inferiores ou, na
 * cota diária, os do Free; #102), agrupados na ordem de `BRANDS` e, dentro da
 * marca, do mais caro para o mais barato pelo custo da mensagem típica. No
 * empate fica a ordem de `active.models` (plano mais alto antes). Sem nome
 * técnico nem plano de origem; modelo que falta, é inválido ou está oculto
 * fica de fora. O resumo do saldo (#91) vai junto.
 */
export function buildCatalog(
  planId: PlanId,
  plan: Plan,
  models: readonly CatalogEntry[],
  pointsPerUsd: number,
  active: ActiveModels,
  balance: BalanceSummary,
): Omit<CatalogResponse, 'imageGeneration' | 'pause'> {
  const byId = new Map(models.map((model) => [model.id, model]));
  const limits = effectivePlan(plan, active);
  const available = active.models.flatMap(({ brand, id }) => {
    const model = byId.get(id);
    if (!model) {
      logger.warn('catalog.plan_model_unavailable', { planId, brand });
      return [];
    }
    return [{ brand, model, costNanoUsd: indicativeNanoUsd(model) }];
  });
  return {
    planId,
    balance,
    freeModels: active.mode === 'free_quota' ? 'free_quota' : null,
    models: BRANDS.flatMap((brand) =>
      available
        .filter((item) => item.brand === brand)
        // Ordenação estável: o empate mantém a ordem dos planos.
        .sort((a, b) => b.costNanoUsd - a.costNanoUsd)
        .map(({ model, costNanoUsd }) => ({
          id: model.id,
          brand,
          indicativeMicropoints: nanoUsdToMicropoints(costNanoUsd, pointsPerUsd),
          contextTokens: effectiveContextTokens(limits, model),
          acceptsImages: acceptsImages(model),
        })),
    ),
  };
}
