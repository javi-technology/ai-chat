import { GRACE_PERIOD_MS, resolveEntitlement, type StripeState } from './entitlement';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function stripe(overrides: Partial<StripeState> = {}): StripeState {
  return {
    subscriptionId: 'sub_1',
    status: 'active',
    planId: 'plus',
    interval: 'month',
    currentPeriodStartMs: NOW - 10 * DAY,
    currentPeriodEndMs: NOW + 20 * DAY,
    cancelAtPeriodEnd: false,
    pastDueSinceMs: null,
    ...overrides,
  };
}

describe('resolveEntitlement', () => {
  it('sem assinatura nem concessão, o plano é o Free', () => {
    expect(resolveEntitlement({}, NOW)).toEqual({
      planId: 'free',
      source: 'free',
      reviewAtMs: null,
    });
  });

  it('assinatura ativa dá o plano do preço pago, sem revisão agendada', () => {
    expect(resolveEntitlement({ stripe: stripe({ planId: 'pro' }) }, NOW)).toEqual({
      planId: 'pro',
      source: 'stripe',
      reviewAtMs: null,
    });
  });

  it('cancelamento vale só na renovação: acesso até o fim do período pago', () => {
    const end = NOW + 5 * DAY;
    const state = stripe({ cancelAtPeriodEnd: true, currentPeriodEndMs: end });
    expect(resolveEntitlement({ stripe: state }, NOW)).toEqual({
      planId: 'plus',
      source: 'stripe',
      reviewAtMs: end,
    });
    expect(resolveEntitlement({ stripe: state }, end)).toMatchObject({ planId: 'free' });
  });

  it('past_due mantém o plano na carência de 7 dias e rebaixa para o Free ao fim dela', () => {
    const since = NOW - 2 * DAY;
    const state = stripe({ status: 'past_due', pastDueSinceMs: since });
    expect(GRACE_PERIOD_MS).toBe(7 * DAY);
    expect(resolveEntitlement({ stripe: state }, NOW)).toEqual({
      planId: 'plus',
      source: 'stripe',
      reviewAtMs: since + 7 * DAY,
    });
    expect(resolveEntitlement({ stripe: state }, since + 7 * DAY)).toEqual({
      planId: 'free',
      source: 'free',
      reviewAtMs: null,
    });
  });

  it('unpaid conta a carência desde a primeira falha', () => {
    const state = stripe({ status: 'unpaid', pastDueSinceMs: NOW - 8 * DAY });
    expect(resolveEntitlement({ stripe: state }, NOW)).toMatchObject({ planId: 'free' });
  });

  it('past_due sem data de início da falha não dá carência (falha fechado)', () => {
    const state = stripe({ status: 'past_due', pastDueSinceMs: null });
    expect(resolveEntitlement({ stripe: state }, NOW)).toMatchObject({ planId: 'free' });
  });

  it.each(['canceled', 'incomplete', 'incomplete_expired', 'paused'] as const)(
    'assinatura %s não dá plano',
    (status) => {
      expect(resolveEntitlement({ stripe: stripe({ status }) }, NOW)).toMatchObject({
        planId: 'free',
        source: 'free',
      });
    },
  );

  it('preço sem plano conhecido não dá plano', () => {
    expect(resolveEntitlement({ stripe: stripe({ planId: null }) }, NOW)).toMatchObject({
      planId: 'free',
    });
  });

  it('concessão manual vigente tem precedência sobre a Stripe e vence na data de fim', () => {
    const endsAtMs = NOW + 3 * DAY;
    const account = {
      stripe: stripe({ planId: 'plus' }),
      manualGrant: { planId: 'pro' as const, endsAtMs },
    };
    expect(resolveEntitlement(account, NOW)).toEqual({
      planId: 'pro',
      source: 'manual',
      reviewAtMs: endsAtMs,
    });
    expect(resolveEntitlement(account, endsAtMs)).toEqual({
      planId: 'plus',
      source: 'stripe',
      reviewAtMs: null,
    });
  });

  it('concessão manual sem data de fim não vence', () => {
    const account = { manualGrant: { planId: 'plus' as const, endsAtMs: null } };
    expect(resolveEntitlement(account, NOW + 1000 * DAY)).toEqual({
      planId: 'plus',
      source: 'manual',
      reviewAtMs: null,
    });
  });
});
