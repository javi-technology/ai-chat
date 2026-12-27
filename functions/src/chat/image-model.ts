import {
  estimateContextTokens,
  IMAGE_GENERATION_TYPICAL_OUTPUT_TOKENS,
  MAX_IMAGE_PROMPT_CHARS,
  type ImageGeneration,
  type PlanId,
} from '@ai-chat/shared';
import { nanoUsdToMicropoints } from '../billing/conversion';
import { imageGenerationNanoUsd, type ImageModelPrice } from '../billing/worst-case';
import { generatesImages, readModel, type CatalogEntry } from '../catalog/catalog';
import { HttpError, imageGenerationUnavailableError } from '../errors';
import type { DailyFreeState } from './image-requests';

/**
 * `models/{id}` do modelo de imagem (#126): `google/gemini-3.1-flash-lite-image`
 * em todos os planos (decisão do dono), criado na operação. Preço e
 * modalidades vêm da `sincronizarModelos`.
 */
export const IMAGE_MODEL_ID = 'gemini-3-1-flash-lite-image';

export type ImageModel = CatalogEntry & { imageOutputNanoUsdPerMTokens: number };

export function asImageModel(model: CatalogEntry | undefined): ImageModel | null {
  if (!model || !generatesImages(model) || model.imageOutputNanoUsdPerMTokens === undefined) {
    return null;
  }
  return { ...model, imageOutputNanoUsdPerMTokens: model.imageOutputNanoUsdPerMTokens };
}

/** Lê o modelo de imagem; ausente, oculto ou sem preço de imagem: `503`. */
export async function readImageModel(db: Parameters<typeof readModel>[0], id: string) {
  let entry: CatalogEntry;
  try {
    entry = await readModel(db, id);
  } catch (error) {
    if (error instanceof HttpError) throw imageGenerationUnavailableError();
    throw error;
  }
  const model = asImageModel(entry);
  if (!model) throw imageGenerationUnavailableError();
  return model;
}

export function imagePrice(model: ImageModel): ImageModelPrice {
  return {
    promptNanoUsdPerMTokens: model.promptNanoUsdPerMTokens,
    completionNanoUsdPerMTokens: model.completionNanoUsdPerMTokens,
    imageOutputNanoUsdPerMTokens: model.imageOutputNanoUsdPerMTokens,
  };
}

/** Tokens da descrição que vai ao modelo: só o prompt atual, sem histórico. */
export function promptTokens(prompt: string): number {
  return estimateContextTokens([prompt]);
}

/** Descrição típica para o custo indicativo (~300 caracteres). */
const TYPICAL_PROMPT_TOKENS = promptTokens('x'.repeat(300));

/**
 * Custo da imagem no `GET /catalog`: o indicativo (imagem típica) e o pior
 * caso da maior descrição aceita, que é o teto da reserva. No Free, o estado
 * da imagem grátis do dia (`null` com ela parada pelo limite diário, #132) e
 * o limite de uma por conversa.
 */
export function imageGenerationCatalog(
  model: ImageModel | null,
  pointsPerUsd: number,
  planId: PlanId,
  dailyFree: DailyFreeState | null,
): ImageGeneration | null {
  if (!model) return null;
  const price = imagePrice(model);
  const free = planId === 'free';
  return {
    indicativeMicropoints: nanoUsdToMicropoints(
      imageGenerationNanoUsd({
        promptTokens: TYPICAL_PROMPT_TOKENS,
        outputTokens: IMAGE_GENERATION_TYPICAL_OUTPUT_TOKENS,
        model: price,
      }),
      pointsPerUsd,
    ),
    worstCaseMicropoints: nanoUsdToMicropoints(
      imageGenerationNanoUsd({
        promptTokens: promptTokens('x'.repeat(MAX_IMAGE_PROMPT_CHARS)),
        model: price,
      }),
      pointsPerUsd,
    ),
    dailyFree,
    onePerConversation: free,
  };
}
