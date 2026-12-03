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
}

export interface WorstCaseInput {
  /** Tokens de entrada estimados. */
  inputTokens: number;
  /** `max_tokens` do plano; inclui os tokens de raciocínio. */
  maxTokens: number;
  /** Modelo pedido e fallbacks (`models`); vale o mais caro. */
  models: readonly ModelPrice[];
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

function costNanoUsd(model: ModelPrice, inputTokens: bigint, maxTokens: bigint): bigint {
  const price = effectivePrice(model, Number(inputTokens));
  const prompt = requireNonNegativeInteger(price.promptNanoUsdPerMTokens, 'Preço de entrada');
  const completion = requireNonNegativeInteger(price.completionNanoUsdPerMTokens, 'Preço de saída');
  const total = inputTokens * prompt + maxTokens * completion;
  return (total + TOKENS_PER_MILLION - 1n) / TOKENS_PER_MILLION;
}

/**
 * Custo de pior caso de uma mensagem, em nano-USD, arredondado para cima:
 * entrada estimada + `max_tokens` (com raciocínio) pelo preço do modelo mais
 * caro da lista. Preço ausente nunca vira zero: lança erro.
 */
export function worstCaseNanoUsd({ inputTokens, maxTokens, models }: WorstCaseInput): number {
  const input = requireNonNegativeInteger(inputTokens, 'Tokens de entrada');
  const output = requireNonNegativeInteger(maxTokens, 'max_tokens');
  if (models.length === 0) {
    throw new RangeError('A lista de modelos precisa ter ao menos um modelo.');
  }
  const highest = models
    .map((model) => costNanoUsd(model, input, output))
    .reduce((a, b) => (b > a ? b : a));
  if (highest > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Pior caso acima do maior inteiro seguro.');
  }
  return Number(highest);
}
