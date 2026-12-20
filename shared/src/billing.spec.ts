import {
  billingStatusSchema,
  changePlanRequestSchema,
  checkoutRequestSchema,
  checkoutResponseSchema,
  portalRequestSchema,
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

  it('origem do checkout (#113): só chat; valor desconhecido é ignorado, sem recusar', () => {
    const subscription = {
      kind: 'subscription',
      planId: 'plus',
      interval: 'month',
      requestId: REQUEST_ID,
    } as const;
    expect(checkoutRequestSchema.parse({ ...subscription, origin: 'chat' })).toEqual({
      ...subscription,
      origin: 'chat',
    });
    const topUp = { kind: 'top_up', amountBrlCents: 2500, requestId: REQUEST_ID } as const;
    expect(checkoutRequestSchema.parse({ ...topUp, origin: 'chat' })).toEqual({
      ...topUp,
      origin: 'chat',
    });
    for (const origin of ['https://exemplo.com', '//exemplo.com', 'account', 1, null]) {
      expect(checkoutRequestSchema.parse({ ...subscription, origin })).toEqual(subscription);
    }
    expect(checkoutRequestSchema.parse(subscription)).toEqual(subscription);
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
          annualPriceBrlCents: 30_000,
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

describe('concessão manual (#10)', () => {
  it('plano: uid, plano pago (ou null para revogar), fim opcional e motivo obrigatório', async () => {
    const { adminPlanGrantRequestSchema } = await import('./billing');
    const grant = {
      uid: 'user-1',
      planId: 'pro',
      endsAt: '2027-02-01T03:00:00.000Z',
      reason: 'Compensação por indisponibilidade',
      requestId: REQUEST_ID,
    };
    expect(adminPlanGrantRequestSchema.parse(grant)).toEqual(grant);
    expect(
      adminPlanGrantRequestSchema.parse({ ...grant, planId: null, endsAt: null }),
    ).toMatchObject({ planId: null, endsAt: null });
    for (const invalid of [
      { ...grant, reason: '' },
      { ...grant, reason: '   ' },
      { ...grant, planId: 'free' },
      { ...grant, uid: '' },
    ]) {
      expect(adminPlanGrantRequestSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('créditos: pontos inteiros positivos até 100.000 e motivo obrigatório', async () => {
    const { adminCreditGrantRequestSchema, MAX_MANUAL_CREDIT_POINTS } = await import('./billing');
    const grant = { uid: 'user-1', points: 500, reason: 'Estorno de falha', requestId: REQUEST_ID };
    expect(adminCreditGrantRequestSchema.parse(grant)).toEqual(grant);
    expect(MAX_MANUAL_CREDIT_POINTS).toBe(100_000);
    for (const points of [0, -1, 1.5, 100_001]) {
      expect(adminCreditGrantRequestSchema.safeParse({ ...grant, points }).success).toBe(false);
    }
    expect(adminCreditGrantRequestSchema.safeParse({ ...grant, reason: '' }).success).toBe(false);
  });
});

describe('portalRequestSchema (#113)', () => {
  it('origem do portal: só chat; o resto é ignorado, sem recusar', () => {
    expect(portalRequestSchema.parse({ origin: 'chat' })).toEqual({ origin: 'chat' });
    expect(portalRequestSchema.parse({})).toEqual({});
    for (const origin of ['https://exemplo.com', '//exemplo.com', 'account', 1, null]) {
      expect(portalRequestSchema.parse({ origin })).toEqual({});
    }
  });
});
