import { IMAGE_GENERATION_MAX_OUTPUT_TOKENS } from '@ai-chat/shared';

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

/** Preços do modelo de imagem (#126), em nano-USD por milhão de tokens. */
export interface ImageModelPrice extends PricePerMillion {
  imageOutputNanoUsdPerMTokens: number;
}

/**
 * Custo de uma imagem gerada (#126), em nano-USD, arredondado para cima: o
 * prompt atual (sem histórico, nem a política, que a `/api/v1/images` não
 * recebe) mais `outputTokens` de saída pelo maior preço de saída do modelo
 * (imagem ou texto). Sem `outputTokens`, é o pior caso da reserva
 * (`IMAGE_GENERATION_MAX_OUTPUT_TOKENS`).
 */
export function imageGenerationNanoUsd({
  promptTokens,
  outputTokens = IMAGE_GENERATION_MAX_OUTPUT_TOKENS,
  model,
}: {
  promptTokens: number;
  outputTokens?: number;
  model: ImageModelPrice;
}): number {
  const input = requireNonNegativeInteger(promptTokens, 'Tokens de entrada');
  const output = requireNonNegativeInteger(outputTokens, 'Tokens de saída');
  const prompt = requireNonNegativeInteger(model.promptNanoUsdPerMTokens, 'Preço de entrada');
  const text = requireNonNegativeInteger(model.completionNanoUsdPerMTokens, 'Preço de saída');
  const image = requireNonNegativeInteger(
    model.imageOutputNanoUsdPerMTokens,
    'Preço de saída de imagem',
  );
  const perOutput = image > text ? image : text;
  const total =
    (input * prompt + output * perOutput + TOKENS_PER_MILLION - 1n) / TOKENS_PER_MILLION;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Custo da imagem acima do maior inteiro seguro.');
  }
  return Number(total);
}
