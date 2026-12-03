/** Preço por milhão de tokens em nano-USD (US$ 1/M = 1e9). */
interface PrecoPorMilhao {
  promptNanoUsdPerMTokens: number;
  completionNanoUsdPerMTokens: number;
}

/** Preço de um modelo do catálogo, com os overrides por tamanho de entrada. */
export interface PrecoModelo extends PrecoPorMilhao {
  modelId: string;
  /** Preço que vale quando a entrada passa de `minPromptTokens`. */
  overrides?: readonly (PrecoPorMilhao & { minPromptTokens: number })[];
}

export interface EntradaPiorCaso {
  /** Tokens de entrada estimados. */
  tokensEntrada: number;
  /** `max_tokens` do plano; inclui os tokens de raciocínio. */
  maxTokens: number;
  /** Modelo pedido e fallbacks (`models`); vale o mais caro. */
  modelos: readonly PrecoModelo[];
}

const TOKENS_POR_MILHAO = 1_000_000n;

function exigirInteiroNaoNegativo(valor: number, nome: string): bigint {
  if (!Number.isSafeInteger(valor) || valor < 0) {
    throw new RangeError(`${nome} precisa ser inteiro não negativo.`);
  }
  return BigInt(valor);
}

function precoVigente(modelo: PrecoModelo, tokensEntrada: number): PrecoPorMilhao {
  let vigente: PrecoPorMilhao = modelo;
  let maiorLimiar = -1;
  for (const override of modelo.overrides ?? []) {
    if (tokensEntrada > override.minPromptTokens && override.minPromptTokens > maiorLimiar) {
      vigente = override;
      maiorLimiar = override.minPromptTokens;
    }
  }
  return vigente;
}

function custoNanoUsd(modelo: PrecoModelo, tokensEntrada: bigint, maxTokens: bigint): bigint {
  const preco = precoVigente(modelo, Number(tokensEntrada));
  const prompt = exigirInteiroNaoNegativo(preco.promptNanoUsdPerMTokens, 'Preço de entrada');
  const completion = exigirInteiroNaoNegativo(preco.completionNanoUsdPerMTokens, 'Preço de saída');
  const total = tokensEntrada * prompt + maxTokens * completion;
  return (total + TOKENS_POR_MILHAO - 1n) / TOKENS_POR_MILHAO;
}

/**
 * Custo de pior caso de uma mensagem, em nano-USD, arredondado para cima:
 * entrada estimada + `max_tokens` (com raciocínio) pelo preço do modelo mais
 * caro da lista. Preço ausente nunca vira zero: lança erro.
 */
export function piorCasoNanoUsd({ tokensEntrada, maxTokens, modelos }: EntradaPiorCaso): number {
  const entrada = exigirInteiroNaoNegativo(tokensEntrada, 'Tokens de entrada');
  const saida = exigirInteiroNaoNegativo(maxTokens, 'max_tokens');
  if (modelos.length === 0) {
    throw new RangeError('A lista de modelos precisa ter ao menos um modelo.');
  }
  const maior = modelos
    .map((modelo) => custoNanoUsd(modelo, entrada, saida))
    .reduce((a, b) => (b > a ? b : a));
  if (maior > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Pior caso acima do maior inteiro seguro.');
  }
  return Number(maior);
}
