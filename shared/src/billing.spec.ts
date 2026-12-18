import {
  billingStatusSchema,
  changePlanRequestSchema,
  checkoutRequestSchema,
  checkoutResponseSchema,
} from './billing';

const REQUEST_ID = '3f1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

describe('checkoutRequestSchema (#10)', () => {
  it('assinatura: plano pago, intervalo e requestId', () => {
    expect(
      checkoutRequestSchema.parse({
        kind: 'subscription',
        planId: 'pro',
        interval: 'year',
        requestId: REQUEST_ID,
      }),
    ).toEqual({ kind: 'subscription', planId: 'pro', interval: 'year', requestId: REQUEST_ID });
  });

  it('recusa assinatura do Free, intervalo desconhecido e requestId fora de uuid', () => {
    for (const invalid of [
      { kind: 'subscription', planId: 'free', interval: 'month', requestId: REQUEST_ID },
      { kind: 'subscription', planId: 'plus', interval: 'week', requestId: REQUEST_ID },
      { kind: 'subscription', planId: 'plus', interval: 'month', requestId: 'abc' },
    ]) {
      expect(checkoutRequestSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('recarga: valor em centavos inteiro e positivo', () => {
    expect(
      checkoutRequestSchema.parse({ kind: 'top_up', amountBrlCents: 2500, requestId: REQUEST_ID }),
    ).toEqual({ kind: 'top_up', amountBrlCents: 2500, requestId: REQUEST_ID });
    for (const amountBrlCents of [0, -100, 10.5, '2500']) {
      expect(
        checkoutRequestSchema.safeParse({ kind: 'top_up', amountBrlCents, requestId: REQUEST_ID })
          .success,
      ).toBe(false);
    }
  });

  it('resposta do checkout traz a URL da Stripe', () => {
    expect(checkoutResponseSchema.parse({ url: 'https://checkout.stripe.com/c/x' })).toEqual({
      url: 'https://checkout.stripe.com/c/x',
    });
  });
});

describe('changePlanRequestSchema (#10)', () => {
  it('aceita plano pago e intervalo', () => {
    expect(changePlanRequestSchema.parse({ planId: 'plus', interval: 'month' })).toEqual({
      planId: 'plus',
      interval: 'month',
    });
    expect(changePlanRequestSchema.safeParse({ planId: 'free', interval: 'month' }).success).toBe(
      false,
    );
  });
});

describe('billingStatusSchema (#10)', () => {
  it('descreve os planos, o plano efetivo e a assinatura', () => {
    const status = {
      enabled: true,
      planId: 'plus',
      planSource: 'stripe',
      plans: [
        {
          planId: 'plus',
          label: 'Plus',
          priceBrlCents: 3000,
          annualPriceBrlCents: 33_000,
          allowancePoints: 5000,
        },
      ],
      subscription: {
        planId: 'plus',
        interval: 'month',
        status: 'past_due',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: '2027-01-23T03:00:00.000Z',
        graceEndsAt: '2027-01-30T03:00:00.000Z',
        scheduledChange: { planId: 'pro', interval: 'year' },
      },
    };
    expect(billingStatusSchema.parse(status)).toEqual(status);
    expect(billingStatusSchema.parse({ ...status, subscription: null }).subscription).toBeNull();
  });
});
