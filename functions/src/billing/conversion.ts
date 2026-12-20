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

/** 1 real = 100 centavos; 1 ponto = 10.000 micropontos por centavo a cada ponto/R$. */
const MICROPOINTS_PER_POINT_PER_CENT = MICROPOINTS_PER_POINT / 100;

/**
 * Converte o valor pago numa recarga (#10), em centavos de real, em
 * micropontos com o fator inteiro de pontos por real (`pointsPerBrl` da
 * versão em `conversionRates/{id}`): `centavos × pointsPerBrl × 10.000`,
 * exato, sem arredondamento.
 */
export function brlCentsToMicropoints(amountBrlCents: number, pointsPerBrl: number): number {
  if (!Number.isSafeInteger(amountBrlCents) || amountBrlCents <= 0) {
    throw new RangeError('Valor em centavos precisa ser inteiro positivo.');
  }
  if (!Number.isSafeInteger(pointsPerBrl) || pointsPerBrl <= 0) {
    throw new RangeError('Fator pontos/R$ precisa ser inteiro positivo.');
  }
  const micropoints = amountBrlCents * pointsPerBrl * MICROPOINTS_PER_POINT_PER_CENT;
  if (!Number.isSafeInteger(micropoints)) {
    throw new RangeError('Valor em micropontos acima do maior inteiro seguro.');
  }
  return micropoints;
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

/** Decimal sem sinal, com notação científica opcional (`0.00000002`, `2e-8`). */
const DECIMAL = /^(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/;

/** Expoente além do qual um valor não nulo já passa do maior inteiro seguro. */
const MAX_DECIMAL_EXPONENT = 32;

/**
 * Converte um preço em USD escrito em decimal (os preços de
 * `GET /api/v1/models` da OpenRouter vêm em USD por token, como string) em
 * nano-USD inteiros por `units` (ex.: 1.000.000 para "por milhão de tokens").
 *
 * Aritmética inteira sobre os dígitos da string, sem ponto flutuante, e
 * arredondamento para cima: o preço gravado nunca fica abaixo do real.
 * Negativo (a OpenRouter usa `-1` em roteadores), inválido ou acima do
 * maior inteiro seguro devolve `null` ("sem dado"), nunca zero.
 */
export function decimalUsdToNanoUsd(usd: unknown, units: number): number | null {
  if (!Number.isSafeInteger(units) || units <= 0) {
    throw new RangeError('Unidades do preço precisam ser inteiro positivo.');
  }
  if (typeof usd !== 'string') return null;
  const match = DECIMAL.exec(usd);
  if (!match) return null;
  const [, integer = '', fraction = '', exponent = '0'] = match;
  const digits = BigInt(integer + fraction);
  if (digits === 0n) return 0;
  // valor = digits × 10^power USD; em nano-USD por `units`, × 10^9 × units.
  const power = Number(exponent) - fraction.length + 9;
  if (power > MAX_DECIMAL_EXPONENT) return null;
  const scaled = digits * BigInt(units);
  // Divisor com mais dígitos que o dividendo: a fração positiva vira 1 nUSD.
  if (-power > scaled.toString().length) return 1;
  const nano = power >= 0 ? scaled * 10n ** BigInt(power) : ceilDiv(scaled, 10n ** BigInt(-power));
  return nano > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(nano);
}

function ceilDiv(dividend: bigint, divisor: bigint): bigint {
  return (dividend + divisor - 1n) / divisor;
}
