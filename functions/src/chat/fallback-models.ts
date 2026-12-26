import { worstCaseNanoUsd } from '../billing/worst-case';
import { acceptsImages, modelPrice, type CatalogEntry } from '../catalog/catalog';

export interface FallbackCandidatesInput {
  /** Modelo pedido. */
  model: CatalogEntry;
  /** Modelos visíveis do catálogo. */
  models: readonly CatalogEntry[];
  /** Ids que o usuário acessa agora (`activeModelIds`). */
  allowedIds: readonly string[];
  /** Tokens de entrada cobrados do usuário, para ordenar pelo custo da mensagem. */
  inputTokens: number;
  /** Tokens que precisam caber no contexto do modelo (com a política de sistema). */
  contextTokens: number;
  maxTokens: number;
  /** Imagens da mensagem atual. */
  images: number;
}

/**
 * Modelos reserva do envio, em ordem de tentativa (#131): só os que o usuário
 * acessa, da mesma faixa do pedido, com contexto suficiente e com visão se
 * houver imagem, do mais barato ao mais caro para esta mensagem. Podem custar
 * mais que o pedido (decisão do dono); o que não cabe no saldo sai na reserva
 * (`reserve`), que também limita a quantidade.
 */
export function fallbackCandidates({
  model,
  models,
  allowedIds,
  inputTokens,
  contextTokens,
  maxTokens,
  images,
}: FallbackCandidatesInput): CatalogEntry[] {
  const seen = new Set([model.openrouterId]);
  return models
    .filter(
      (entry) =>
        allowedIds.includes(entry.id) &&
        entry.tier === model.tier &&
        entry.contextTokens >= contextTokens &&
        (images === 0 || acceptsImages(entry)),
    )
    .map((entry) => ({
      entry,
      cost: worstCaseNanoUsd({ inputTokens, maxTokens, models: [modelPrice(entry)], images }),
    }))
    .sort((a, b) => a.cost - b.cost || (a.entry.id < b.entry.id ? -1 : 1))
    .map(({ entry }) => entry)
    .filter(({ openrouterId }) => {
      if (seen.has(openrouterId)) return false;
      seen.add(openrouterId);
      return true;
    });
}
