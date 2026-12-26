import type { MonthlyParameters } from '@ai-chat/shared';
import { rowAmounts, sumRows, type RowInputs } from './margin';

const PARAMETERS: MonthlyParameters = {
  brlPerUsdE4: 54_000,
  openrouterFeeBps: 550,
  paymentFeeBps: 400,
  taxBps: 600,
};

const INPUTS: RowInputs = {
  revenueBrlCents: 3_000,
  usageNanoUsd: 1_500_000_000,
  absorbedNanoUsd: 100,
  refundedNanoUsd: 200,
  classifierNanoUsd: 400_000_000,
  freeImageNanoUsd: 100_000_000,
  estimated: false,
};

describe('margem por linha (#135)', () => {
  it('converte com inteiros: custo com a taxa da OpenRouter, taxa da Stripe e imposto', () => {
    const { estimated, ...recorded } = INPUTS;
    expect(rowAmounts(INPUTS, PARAMETERS)).toEqual({
      ...recorded,
      marginIncomplete: estimated,
      // R$ 30,00 / 5,40 = US$ 5,555555555 (para baixo).
      revenueNanoUsd: 5_555_555_555,
      totalCostNanoUsd: 2_000_000_000,
      // US$ 2 × 1,055 × 5,40 = R$ 11,394, para cima.
      totalCostBrlCents: 1_140,
      paymentFeeBrlCents: 120,
      taxBrlCents: 180,
      marginBrlCents: 1_560,
      marginBps: 5_200,
    });
  });

  it('custo mínimo arredonda para cima: nunca vira zero', () => {
    const inputs = { ...INPUTS, usageNanoUsd: 1, classifierNanoUsd: 0, freeImageNanoUsd: 0 };
    expect(rowAmounts(inputs, PARAMETERS).totalCostBrlCents).toBe(1);
  });

  it('zero digitado vale zero', () => {
    const row = rowAmounts(INPUTS, { ...PARAMETERS, paymentFeeBps: 0, taxBps: 0 });
    expect(row).toMatchObject({ paymentFeeBrlCents: 0, taxBrlCents: 0, marginBrlCents: 1_860 });
  });

  it.each([
    ['brlPerUsdE4', { revenueNanoUsd: null, totalCostBrlCents: null, paymentFeeBrlCents: 120 }],
    ['openrouterFeeBps', { revenueNanoUsd: 5_555_555_555, totalCostBrlCents: null }],
    ['paymentFeeBps', { paymentFeeBrlCents: null, totalCostBrlCents: 1_140 }],
    ['taxBps', { taxBrlCents: null, totalCostBrlCents: 1_140 }],
  ] as const)('sem %s, o que depende dele e a margem ficam sem dado', (field, expected) => {
    const row = rowAmounts(INPUTS, { ...PARAMETERS, [field]: null });
    expect(row).toMatchObject({ ...expected, marginBrlCents: null, marginBps: null });
  });

  it('sem o custo do classificador ou da imagem, custo total e margem ficam sem dado', () => {
    for (const field of ['classifierNanoUsd', 'freeImageNanoUsd'] as const) {
      expect(rowAmounts({ ...INPUTS, [field]: null }, PARAMETERS)).toMatchObject({
        usageNanoUsd: 1_500_000_000,
        totalCostNanoUsd: null,
        totalCostBrlCents: null,
        marginBrlCents: null,
      });
    }
  });

  it('faltando taxa, a margem fica sem dado mas o registro do mês não está incompleto', () => {
    const row = rowAmounts(INPUTS, { ...PARAMETERS, taxBps: null });
    expect(row).toMatchObject({ marginBrlCents: null, marginIncomplete: false });
  });

  it('sem receita, a margem em reais é o custo negativo e o percentual não existe', () => {
    const row = rowAmounts({ ...INPUTS, revenueBrlCents: 0 }, PARAMETERS);
    expect(row).toMatchObject({ marginBrlCents: -1_140, marginBps: null });
  });

  it('receita negativa (reembolso) arredonda a receita em dólar para baixo', () => {
    const row = rowAmounts({ ...INPUTS, revenueBrlCents: -3_000 }, PARAMETERS);
    expect(row).toMatchObject({
      revenueNanoUsd: -5_555_555_556,
      paymentFeeBrlCents: -120,
      marginBps: null,
    });
  });

  it('o total é a soma exata das linhas e perde o dado quando uma linha não o tem', () => {
    const row = rowAmounts(INPUTS, PARAMETERS);
    const total = sumRows([row, row, row]);
    expect(total).toMatchObject({
      revenueBrlCents: 9_000,
      totalCostBrlCents: 3_420,
      marginBrlCents: 4_680,
      marginBps: 5_200,
    });
    const missing = rowAmounts({ ...INPUTS, classifierNanoUsd: null }, PARAMETERS);
    expect(sumRows([row, missing])).toMatchObject({
      usageNanoUsd: 3_000_000_000,
      classifierNanoUsd: null,
      marginBrlCents: null,
      marginBps: null,
    });
  });
});
