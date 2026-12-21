import { logger } from 'firebase-functions';
import { z } from 'zod';
import { decimalUsdToNanoUsd } from '../billing/conversion';

const MODELS_URL = 'https://openrouter.ai/api/v1/models';

/**
 * Prazo da consulta ao catálogo (cerca de 500 modelos, algumas centenas de
 * KB). Cobre também a leitura do corpo; estourado, a sincronização falha sem
 * gravar nada.
 */
export const MODELS_TIMEOUT_MS = 30_000;

const PER_MILLION_TOKENS = 1_000_000;

/** Campos de catálogo de um modelo da OpenRouter, já em nano-USD. */
export interface OpenRouterModel {
  openrouterId: string;
  contextTokens: number;
  promptNanoUsdPerMTokens: number;
  completionNanoUsdPerMTokens: number;
  inputModalities: string[];
  /** `architecture.output_modalities` (#126); ausente quando o item não traz. */
  outputModalities?: string[];
  /** Ausente quando o modelo não cobra por imagem (`pricing.image` ausente ou `0`). */
  imageNanoUsdPerImage?: number;
  /**
   * Preço por milhão de tokens de saída de imagem (`pricing.image_output`, #126);
   * ausente quando o item não traz ou traz `0`.
   */
  imageOutputNanoUsdPerMTokens?: number;
}

export type ModelsResult =
  /** `invalidIds`: slugs de itens presentes, mas inválidos (ignorados). */
  | { kind: 'ok'; models: OpenRouterModel[]; invalidIds: string[] }
  | { kind: 'failed'; reason: 'network' | 'timeout' | 'invalid_payload' }
  | { kind: 'failed'; reason: 'http'; status: number };

export interface ModelsOptions {
  fetch?: typeof fetch;
}

/** Envelope da resposta; cada item é validado à parte. */
const envelopeSchema = z.object({ data: z.array(z.unknown()) });

const itemSchema = z.object({
  id: z.string().min(1),
  context_length: z.number().int().positive(),
  architecture: z.object({
    input_modalities: z.array(z.string().min(1)),
    output_modalities: z.array(z.string().min(1)).optional(),
  }),
  pricing: z.object({
    prompt: z.string(),
    completion: z.string(),
    image: z.string().nullish(),
    image_output: z.string().nullish(),
  }),
});

/**
 * Catálogo atual da OpenRouter (`GET /api/v1/models`, público, sem chave).
 * Falha de rede, prazo, HTTP fora de 2xx ou envelope inválido devolvem
 * `failed`; item inválido isolado (ex.: preço `-1` dos roteadores) é
 * ignorado com aviso, sem derrubar os outros.
 */
export async function fetchOpenRouterModels({
  fetch: fetchFn = fetch,
}: ModelsOptions = {}): Promise<ModelsResult> {
  // `setTimeout` em vez de `AbortSignal.timeout`: o prazo também cobre a
  // leitura do corpo e é controlável pelos fake timers dos testes.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, MODELS_TIMEOUT_MS);
  try {
    return await requestModels(fetchFn, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function requestModels(fetchFn: typeof fetch, signal: AbortSignal): Promise<ModelsResult> {
  let body: unknown;
  try {
    const response = await fetchFn(MODELS_URL, { signal });
    if (!response.ok) return { kind: 'failed', reason: 'http', status: response.status };
    body = await response.json();
  } catch (error) {
    if (signal.aborted) return { kind: 'failed', reason: 'timeout' };
    if (error instanceof SyntaxError) return { kind: 'failed', reason: 'invalid_payload' };
    return { kind: 'failed', reason: 'network' };
  }
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) return { kind: 'failed', reason: 'invalid_payload' };
  const models: OpenRouterModel[] = [];
  const invalidIds: string[] = [];
  for (const raw of envelope.data.data) {
    const model = parseItem(raw);
    if (model) {
      models.push(model);
      continue;
    }
    const openrouterId = rawId(raw);
    logger.warn('openrouter.models_invalid_item', { openrouterId });
    if (openrouterId !== null) invalidIds.push(openrouterId);
  }
  return { kind: 'ok', models, invalidIds };
}

function parseItem(raw: unknown): OpenRouterModel | null {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { id, context_length, architecture, pricing } = parsed.data;
  const prompt = decimalUsdToNanoUsd(pricing.prompt, PER_MILLION_TOKENS);
  const completion = decimalUsdToNanoUsd(pricing.completion, PER_MILLION_TOKENS);
  const image = pricing.image == null ? 0 : decimalUsdToNanoUsd(pricing.image, 1);
  const imageOutput =
    pricing.image_output == null
      ? 0
      : decimalUsdToNanoUsd(pricing.image_output, PER_MILLION_TOKENS);
  if (prompt === null || completion === null || image === null || imageOutput === null) {
    return null;
  }
  const outputModalities = architecture.output_modalities;
  return {
    openrouterId: id,
    contextTokens: context_length,
    promptNanoUsdPerMTokens: prompt,
    completionNanoUsdPerMTokens: completion,
    inputModalities: architecture.input_modalities,
    ...(outputModalities ? { outputModalities } : {}),
    ...(image > 0 ? { imageNanoUsdPerImage: image } : {}),
    ...(imageOutput > 0 ? { imageOutputNanoUsdPerMTokens: imageOutput } : {}),
  };
}

/** Slug do item para o log (dado público do catálogo, sem PII); ausente, `null`. */
function rawId(raw: unknown): string | null {
  const id = z.object({ id: z.string().min(1) }).safeParse(raw);
  return id.success ? id.data.id : null;
}
