import {
  brlCentsToMicropoints,
  decimalUsdToNanoUsd,
  MICROPOINTS_PER_POINT,
  nanoUsdToMicropoints,
  usdToNanoUsd,
} from './conversion';

describe('nanoUsdToMicropoints', () => {
  it('converte US$ 1 em fator × 1.000.000 micropontos', () => {
    expect(nanoUsdToMicropoints(1_000_000_000, 2857)).toBe(2857 * MICROPOINTS_PER_POINT);
  });

  it('arredonda para cima a fração de microponto', () => {
    // 350 µUSD × 2857 / 1000 = 999.950 micropontos exatos
    expect(nanoUsdToMicropoints(350_000, 2857)).toBe(999_950);
    // 1 nUSD × 2857 / 1000 = 2,857 → 3
    expect(nanoUsdToMicropoints(1, 2857)).toBe(3);
    expect(nanoUsdToMicropoints(554, 2857)).toBe(1583); // 1582,778 → 1583
  });

  it('não cobra nada de custo zero', () => {
    expect(nanoUsdToMicropoints(0, 2857)).toBe(0);
  });

  it('usa aritmética inteira sem perder precisão em valores grandes', () => {
    // 9e12 nUSD × 2857 passa de Number.MAX_SAFE_INTEGER no produto intermediário
    expect(nanoUsdToMicropoints(9_000_000_000_000, 2857)).toBe(25_713_000_000_000);
  });

  it('recusa resultado acima do maior inteiro seguro', () => {
    expect(() => nanoUsdToMicropoints(Number.MAX_SAFE_INTEGER, 2857)).toThrow(RangeError);
  });

  it.each([
    [-1, 2857],
    [1.5, 2857],
    [10, 0],
    [10, 2857.5],
    [Number.NaN, 2857],
  ])('rejeita custo %s ou fator %s inválidos', (cost, rate) => {
    expect(() => nanoUsdToMicropoints(cost, rate)).toThrow(RangeError);
  });
});

describe('usdToNanoUsd', () => {
  it('converte o custo em USD da OpenRouter em nano-USD inteiros', () => {
    expect(usdToNanoUsd(0.000000554)).toBe(554);
    expect(usdToNanoUsd(0.001711)).toBe(1_711_000);
    expect(usdToNanoUsd(0)).toBe(0);
  });

  it('arredonda para cima a fração de nano-USD', () => {
    expect(usdToNanoUsd(0.0000000001)).toBe(1);
  });

  it.each([undefined, null, -0.1, Number.NaN, Number.POSITIVE_INFINITY, '0.1'])(
    'devolve null (sem dado) para custo ausente ou inválido: %s',
    (value) => {
      expect(usdToNanoUsd(value)).toBeNull();
    },
  );
});

describe('decimalUsdToNanoUsd', () => {
  it('converte o preço em USD por token (string da OpenRouter) em nano-USD por milhão', () => {
    expect(decimalUsdToNanoUsd('0.00000002', 1_000_000)).toBe(20_000_000);
    expect(decimalUsdToNanoUsd('0.0000025', 1_000_000)).toBe(2_500_000_000);
    expect(decimalUsdToNanoUsd('0.000000075', 1_000_000)).toBe(75_000_000);
    expect(decimalUsdToNanoUsd('0', 1_000_000)).toBe(0);
  });

  it('converte o preço por imagem em nano-USD por imagem', () => {
    expect(decimalUsdToNanoUsd('0.001445', 1)).toBe(1_445_000);
    expect(decimalUsdToNanoUsd('0.0006125', 1)).toBe(612_500);
  });

  it('aceita notação científica', () => {
    expect(decimalUsdToNanoUsd('2e-8', 1_000_000)).toBe(20_000_000);
    expect(decimalUsdToNanoUsd('1.5E-7', 1_000_000)).toBe(150_000_000);
  });

  it('é exata onde o ponto flutuante erra (sem cobrar 1 nUSD a menos)', () => {
    // 0.0000001 × 1e15 em float dá 99999999.99999999.
    expect(decimalUsdToNanoUsd('0.0000001', 1_000_000)).toBe(100_000_000);
    expect(decimalUsdToNanoUsd('0.000000123456789012345', 1_000_000)).toBe(123_456_790);
  });

  it('arredonda para cima a fração de nano-USD (nunca subestima o preço)', () => {
    expect(decimalUsdToNanoUsd('0.0000000000000001', 1_000_000)).toBe(1);
    expect(decimalUsdToNanoUsd('0.0000000001', 1)).toBe(1);
  });

  it('não trava com expoente extremo: fração mínima vira 1 nUSD, zero continua zero', () => {
    expect(decimalUsdToNanoUsd('1e-999999999', 1_000_000)).toBe(1);
    expect(decimalUsdToNanoUsd('0e999999999', 1_000_000)).toBe(0);
    expect(decimalUsdToNanoUsd('1e999999999', 1_000_000)).toBeNull();
  });

  it.each(['-1', '-0.000001', '', 'abc', '0x10', '1,5', ' 1', 'NaN', 'Infinity', '1e400'])(
    'devolve null (sem dado) para preço negativo, inválido ou fora do inteiro seguro: %j',
    (value) => {
      expect(decimalUsdToNanoUsd(value, 1_000_000)).toBeNull();
    },
  );

  it.each([undefined, null, 0.1, 1])('devolve null para valor que não é string: %s', (value) => {
    expect(decimalUsdToNanoUsd(value, 1)).toBeNull();
  });
});

describe('decimalUsdToNanoUsd: unidades', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejeita units que não é inteiro positivo seguro: %s',
    (units) => {
      expect(() => decimalUsdToNanoUsd('0.000001', units)).toThrow(RangeError);
    },
  );
});

describe('brlCentsToMicropoints (#10)', () => {
  it('converte centavos de real com o fator inteiro de pontos por real, sem arredondar', () => {
    // R$ 25,50 × 40 pontos/R$ = 1.020 pontos
    expect(brlCentsToMicropoints(2550, 40)).toBe(1_020_000_000);
    expect(brlCentsToMicropoints(1000, 1)).toBe(10_000_000);
  });

  it.each([
    [0, 40],
    [-1, 40],
    [10.5, 40],
    [1000, 0],
    [1000, 1.5],
  ])('recusa valor (%s) ou fator (%s) fora do formato', (cents, rate) => {
    expect(() => brlCentsToMicropoints(cents, rate)).toThrow(RangeError);
  });
});
