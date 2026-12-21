import { PLAN_DEFINITIONS } from '@ai-chat/shared';
import { parsePlanPriceArgs, planPriceUpdates } from './plan-prices';

describe('planPriceUpdates (#10)', () => {
  it('aceita id de preço da Stripe com sublinhado (ex.: price_1Abc_Xyz)', () => {
    const updates = planPriceUpdates(
      { STRIPE_PRICE_PLUS_MONTH: 'price_1Abc_Xyz9' },
      PLAN_DEFINITIONS,
    );
    expect(updates[0]?.fields).toMatchObject({ 'stripePriceIds.month': 'price_1Abc_Xyz9' });
  });

  it('leva os preços da #10 aos documentos plans/plus e plans/pro', () => {
    expect(planPriceUpdates({}, PLAN_DEFINITIONS)).toEqual([
      { path: 'plans/plus', fields: { priceBrlCents: 3000, annualPriceBrlCents: 30_000 } },
      { path: 'plans/pro', fields: { priceBrlCents: 9000, annualPriceBrlCents: 90_000 } },
    ]);
  });

  it('inclui os preços da Stripe informados, por plano e intervalo', () => {
    const updates = planPriceUpdates(
      {
        STRIPE_PRICE_PLUS_MONTH: 'price_a',
        STRIPE_PRICE_PLUS_YEAR: 'price_b',
        STRIPE_PRICE_PRO_MONTH: 'price_c',
      },
      PLAN_DEFINITIONS,
    );
    expect(updates[0]?.fields).toMatchObject({
      'stripePriceIds.month': 'price_a',
      'stripePriceIds.year': 'price_b',
    });
    expect(updates[1]?.fields).toMatchObject({ 'stripePriceIds.month': 'price_c' });
    expect(updates[1]?.fields).not.toHaveProperty('stripePriceIds.year');
  });

  it('recusa id de preço fora do formato da Stripe', () => {
    expect(() =>
      planPriceUpdates({ STRIPE_PRICE_PRO_YEAR: 'pro-anual' }, PLAN_DEFINITIONS),
    ).toThrow('STRIPE_PRICE_PRO_YEAR');
  });
});

describe('parsePlanPriceArgs', () => {
  it('sem --apply é só simulação; aplicar exige o projeto explícito', () => {
    expect(parsePlanPriceArgs([])).toEqual({ apply: false, projectId: null });
    expect(parsePlanPriceArgs(['--apply', '--project', 'aichat-a7bbe'])).toEqual({
      apply: true,
      projectId: 'aichat-a7bbe',
    });
    expect(() => parsePlanPriceArgs(['--apply'])).toThrow('--project');
  });

  it('recusa um outro argumento no lugar do id do projeto (#125)', () => {
    expect(() => parsePlanPriceArgs(['--project', '--apply'])).toThrow('--project');
    expect(() => parsePlanPriceArgs(['--apply', '--project', '--x'])).toThrow('--project');
  });
});
