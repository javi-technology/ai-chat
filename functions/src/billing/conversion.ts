/** 1 ponto = 1.000.000 micropontos. Saldo e lançamentos guardam micropontos inteiros. */
export const MICROPOINTS_PER_POINT = 1_000_000;

const NANO_USD_PER_USD = 1e9;

/**
 * Converte custo em nano-USD em micropontos com o fator inteiro de pontos por
 * USD: `ceil(costNanoUsd × pointsPerUsd / 1000)`, em aritmética inteira.
 *
 * Único ponto de arredondamento do dinheiro (bloco 1 das regras de negócio):
 * sempre para cima, no consumo e na reserva.
 */
export function nanoUsdToMicropoints(costNanoUsd: number, pointsPerUsd: number): number {
  if (!Number.isSafeInteger(costNanoUsd) || costNanoUsd < 0) {
    throw new RangeError('Custo em nano-USD precisa ser inteiro não negativo.');
  }
  if (!Number.isSafeInteger(pointsPerUsd) || pointsPerUsd <= 0) {
    throw new RangeError('Fator pontos/USD precisa ser inteiro positivo.');
  }
  const product = BigInt(costNanoUsd) * BigInt(pointsPerUsd);
  const micropoints = (product + 999n) / 1000n;
  if (micropoints > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Valor em micropontos acima do maior inteiro seguro.');
  }
  return Number(micropoints);
}

/**
 * Converte o custo em USD devolvido pela OpenRouter (`usage.cost`,
 * `total_cost`) em nano-USD inteiros, arredondando para cima a fração.
 * Valor ausente ou inválido devolve `null` ("sem dado"), nunca zero.
 */
export function usdToNanoUsd(usd: unknown): number | null {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
    return null;
  }
  const nano = usd * NANO_USD_PER_USD;
  const nearestInteger = Math.round(nano);
  // Ruído de ponto flutuante (ex.: 554,0000000001) não vira 1 nUSD a mais.
  if (Math.abs(nano - nearestInteger) < 1e-6) {
    return nearestInteger;
  }
  return Math.ceil(nano);
}
