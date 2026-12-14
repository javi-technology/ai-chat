import { estimateImageTokens } from '@ai-chat/shared';

/** Preço por milhão de tokens em nano-USD (US$ 1/M = 1e9). */
interface PricePerMillion {
  promptNanoUsdPerMTokens: number;
  completionNanoUsdPerMTokens: number;
}

/** Preço de um modelo do catálogo, com os overrides por tamanho de entrada. */
export interface ModelPrice extends PricePerMillion {
  modelId: string;
  /** Preço que vale quando a entrada passa de `minPromptTokens`. */
  overrides?: readonly (PricePerMillion & { minPromptTokens: number })[];
  /** Preço por imagem de entrada (`pricing.image` da OpenRouter), quando o modelo cobra (#83). */
  imageNanoUsdPerImage?: number;
}

export interface WorstCaseInput {
  /** Tokens de entrada estimados. */
  inputTokens: number;
  /** `max_tokens` do plano; inclui os tokens de raciocínio. */
  maxTokens: number;
  /** Modelo pedido e fallbacks (`models`); vale o mais caro. */
  models: readonly ModelPrice[];
  /** Imagens de entrada (#83); os tokens delas já vêm em `inputTokens`. */
  images?: number;
}

const TOKENS_PER_MILLION = 1_000_000n;

function requireNonNegativeInteger(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} precisa ser inteiro não negativo.`);
  }
  return BigInt(value);
}

function effectivePrice(model: ModelPrice, inputTokens: number): PricePerMillion {
  let effective: PricePerMillion = model;
  let highestThreshold = -1;
  for (const override of model.overrides ?? []) {
    if (inputTokens > override.minPromptTokens && override.minPromptTokens > highestThreshold) {
      effective = override;
      highestThreshold = override.minPromptTokens;
    }
  }
  return effective;
}

function costNanoUsd(
  model: ModelPrice,
  inputTokens: bigint,
  maxTokens: bigint,
  images: bigint,
): bigint {
  const price = effectivePrice(model, Number(inputTokens));
  const prompt = requireNonNegativeInteger(price.promptNanoUsdPerMTokens, 'Preço de entrada');
  const completion = requireNonNegativeInteger(price.completionNanoUsdPerMTokens, 'Preço de saída');
  const perImage = requireNonNegativeInteger(model.imageNanoUsdPerImage ?? 0, 'Preço por imagem');
  const total = inputTokens * prompt + maxTokens * completion;
  return (total + TOKENS_PER_MILLION - 1n) / TOKENS_PER_MILLION + images * perImage;
}

/**
 * Custo de pior caso de uma mensagem, em nano-USD, arredondado para cima:
 * entrada estimada + `max_tokens` (com raciocínio) + imagens pelo preço do
 * modelo mais caro da lista. Preço ausente nunca vira zero: lança erro.
 */
export function worstCaseNanoUsd({
  inputTokens,
  maxTokens,
  models,
  images = 0,
}: WorstCaseInput): number {
  const input = requireNonNegativeInteger(inputTokens, 'Tokens de entrada');
  const output = requireNonNegativeInteger(maxTokens, 'max_tokens');
  const imageCount = requireNonNegativeInteger(images, 'Imagens');
  if (models.length === 0) {
    throw new RangeError('A lista de modelos precisa ter ao menos um modelo.');
  }
  const highest = models
    .map((model) => costNanoUsd(model, input, output, imageCount))
    .reduce((a, b) => (b > a ? b : a));
  if (highest > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Pior caso acima do maior inteiro seguro.');
  }
  return Number(highest);
}

export interface ImageDescriptionWorstCaseInput {
  /** Modelo de visão que converte a imagem em texto (#85). */
  model: ModelPrice;
  /** Tokens da instrução que acompanha a imagem. */
  promptTokens: number;
  /** `max_tokens` da descrição. */
  maxTokens: number;
}

/**
 * Pior caso da conversão de uma imagem em texto (#85), em nano-USD: a
 * instrução, o teto estimado de tokens da imagem, o `max_tokens` da descrição
 * e o preço por imagem do modelo de visão. Cada imagem é uma etapa com
 * reserva própria.
 */
export function imageDescriptionWorstCaseNanoUsd({
  model,
  promptTokens,
  maxTokens,
}: ImageDescriptionWorstCaseInput): number {
  return worstCaseNanoUsd({
    inputTokens: promptTokens + estimateImageTokens(1),
    maxTokens,
    models: [model],
    images: 1,
  });
}
