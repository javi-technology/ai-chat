import type Stripe from 'stripe';
import { invoiceCycle, subscriptionSnapshot, type PriceCatalog } from './stripe-mapper';

const PRICES: PriceCatalog = new Map([
  ['price_plus_month', { planId: 'plus', interval: 'month' }],
  ['price_pro_year', { planId: 'pro', interval: 'year' }],
]);

const START = 1_798_000_000;
const END = START + 30 * 86_400;

function subscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: 'sub_1',
    object: 'subscription',
    customer: 'cus_1',
    status: 'active',
    cancel_at_period_end: false,
    cancel_at: null,
    metadata: { uid: 'user-1' },
    items: {
      object: 'list',
      data: [
        {
          id: 'si_1',
          price: { id: 'price_plus_month' },
          current_period_start: START,
          current_period_end: END,
        },
      ],
    },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

describe('subscriptionSnapshot', () => {
  it('traduz a assinatura: plano e intervalo pelo preço, período em ms e o uid dos metadados', () => {
    expect(subscriptionSnapshot(subscription(), PRICES)).toEqual({
      uid: 'user-1',
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      status: 'active',
      planId: 'plus',
      interval: 'month',
      currentPeriodStartMs: START * 1000,
      currentPeriodEndMs: END * 1000,
      cancelAtPeriodEnd: false,
    });
  });

  it('preço fora do catálogo não vira plano; sem uid nos metadados, uid nulo', () => {
    const snapshot = subscriptionSnapshot(
      subscription({
        metadata: {},
        customer: { id: 'cus_2' },
        items: {
          data: [
            { price: { id: 'price_x' }, current_period_start: START, current_period_end: END },
          ],
        },
      }),
      PRICES,
    );
    expect(snapshot).toMatchObject({
      uid: null,
      customerId: 'cus_2',
      planId: null,
      interval: null,
    });
  });

  it('cancel_at agendado conta como cancelamento na data marcada', () => {
    const at = START + 10 * 86_400;
    expect(subscriptionSnapshot(subscription({ cancel_at: at }), PRICES)).toMatchObject({
      cancelAtPeriodEnd: true,
      currentPeriodEndMs: at * 1000,
    });
  });

  it('status desconhecido falha fechado como cancelado', () => {
    expect(subscriptionSnapshot(subscription({ status: 'novo' }), PRICES).status).toBe('canceled');
  });
});

function invoice(overrides: Record<string, unknown> = {}): Stripe.Invoice {
  return {
    id: 'in_1',
    object: 'invoice',
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: 'sub_1', metadata: { uid: 'user-1' } },
    },
    lines: {
      data: [
        {
          period: { start: START, end: END },
          pricing: { type: 'price_details', price_details: { price: 'price_pro_year' } },
        },
      ],
    },
    ...overrides,
  } as unknown as Stripe.Invoice;
}

describe('invoiceCycle', () => {
  it('identifica a assinatura, o plano pago e o início do ciclo da fatura', () => {
    expect(invoiceCycle(invoice(), PRICES)).toEqual({
      invoiceId: 'in_1',
      subscriptionId: 'sub_1',
      uid: 'user-1',
      planId: 'pro',
      interval: 'year',
      periodStartMs: START * 1000,
      periodEndMs: END * 1000,
    });
  });

  it('fatura sem assinatura ou sem preço de plano não é ciclo', () => {
    expect(invoiceCycle(invoice({ parent: null }), PRICES)).toBeNull();
    expect(
      invoiceCycle(
        invoice({
          lines: {
            data: [
              {
                period: { start: START, end: END },
                pricing: { type: 'price_details', price_details: { price: 'price_x' } },
              },
            ],
          },
        }),
        PRICES,
      ),
    ).toBeNull();
  });
});
