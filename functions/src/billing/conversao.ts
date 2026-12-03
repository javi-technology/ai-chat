/** 1 ponto = 1.000.000 micropontos. Saldo e lançamentos guardam micropontos inteiros. */
export const MICROPONTOS_POR_PONTO = 1_000_000;

const NANO_USD_POR_USD = 1e9;

/**
 * Converte custo em nano-USD em micropontos com o fator inteiro de pontos por
 * USD: `ceil(custoNanoUsd × fator / 1000)`, em aritmética inteira.
 *
 * Único ponto de arredondamento do dinheiro (bloco 1 das regras de negócio):
 * sempre para cima, no consumo e na reserva.
 */
export function nanoUsdParaMicropontos(custoNanoUsd: number, pointsPerUsd: number): number {
  if (!Number.isSafeInteger(custoNanoUsd) || custoNanoUsd < 0) {
    throw new RangeError('Custo em nano-USD precisa ser inteiro não negativo.');
  }
  if (!Number.isSafeInteger(pointsPerUsd) || pointsPerUsd <= 0) {
    throw new RangeError('Fator pontos/USD precisa ser inteiro positivo.');
  }
  const produto = BigInt(custoNanoUsd) * BigInt(pointsPerUsd);
  const micropontos = (produto + 999n) / 1000n;
  if (micropontos > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Valor em micropontos acima do maior inteiro seguro.');
  }
  return Number(micropontos);
}

/**
 * Converte o custo em USD devolvido pela OpenRouter (`usage.cost`,
 * `total_cost`) em nano-USD inteiros, arredondando para cima a fração.
 * Valor ausente ou inválido devolve `null` ("sem dado"), nunca zero.
 */
export function usdParaNanoUsd(usd: unknown): number | null {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
    return null;
  }
  const nano = usd * NANO_USD_POR_USD;
  const inteiroMaisProximo = Math.round(nano);
  // Ruído de ponto flutuante (ex.: 554,0000000001) não vira 1 nUSD a mais.
  if (Math.abs(nano - inteiroMaisProximo) < 1e-6) {
    return inteiroMaisProximo;
  }
  return Math.ceil(nano);
}
