import { MICROPONTOS_POR_PONTO, nanoUsdParaMicropontos, usdParaNanoUsd } from './conversao';

describe('nanoUsdParaMicropontos', () => {
  it('converte US$ 1 em fator × 1.000.000 micropontos', () => {
    expect(nanoUsdParaMicropontos(1_000_000_000, 2857)).toBe(2857 * MICROPONTOS_POR_PONTO);
  });

  it('arredonda para cima a fração de microponto', () => {
    // 350 µUSD × 2857 / 1000 = 999.950 micropontos exatos
    expect(nanoUsdParaMicropontos(350_000, 2857)).toBe(999_950);
    // 1 nUSD × 2857 / 1000 = 2,857 → 3
    expect(nanoUsdParaMicropontos(1, 2857)).toBe(3);
    expect(nanoUsdParaMicropontos(554, 2857)).toBe(1583); // 1582,778 → 1583
  });

  it('não cobra nada de custo zero', () => {
    expect(nanoUsdParaMicropontos(0, 2857)).toBe(0);
  });

  it('usa aritmética inteira sem perder precisão em valores grandes', () => {
    // 9e12 nUSD × 2857 passa de Number.MAX_SAFE_INTEGER no produto intermediário
    expect(nanoUsdParaMicropontos(9_000_000_000_000, 2857)).toBe(25_713_000_000_000);
  });

  it('recusa resultado acima do maior inteiro seguro', () => {
    expect(() => nanoUsdParaMicropontos(Number.MAX_SAFE_INTEGER, 2857)).toThrow(RangeError);
  });

  it.each([
    [-1, 2857],
    [1.5, 2857],
    [10, 0],
    [10, 2857.5],
    [Number.NaN, 2857],
  ])('rejeita custo %s ou fator %s inválidos', (custo, fator) => {
    expect(() => nanoUsdParaMicropontos(custo, fator)).toThrow(RangeError);
  });
});

describe('usdParaNanoUsd', () => {
  it('converte o custo em USD da OpenRouter em nano-USD inteiros', () => {
    expect(usdParaNanoUsd(0.000000554)).toBe(554);
    expect(usdParaNanoUsd(0.001711)).toBe(1_711_000);
    expect(usdParaNanoUsd(0)).toBe(0);
  });

  it('arredonda para cima a fração de nano-USD', () => {
    expect(usdParaNanoUsd(0.0000000001)).toBe(1);
  });

  it.each([undefined, null, -0.1, Number.NaN, Number.POSITIVE_INFINITY, '0.1'])(
    'devolve null (sem dado) para custo ausente ou inválido: %s',
    (valor) => {
      expect(usdParaNanoUsd(valor)).toBeNull();
    },
  );
});
