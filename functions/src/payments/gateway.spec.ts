import type Stripe from 'stripe';
import { lazyStripeGateway, stripeGateway } from './gateway';

type Call = [string, ...unknown[]];

/** Stripe falsa: grava as chamadas e devolve o que cada teste define. */
function fakeStripe(
  subscription: Record<string, unknown> = {},
  existingSchedule: Record<string, unknown> = {},
) {
  const calls: Call[] = [];
  const record =
    (name: string, result: unknown = {}) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return Promise.resolve(result);
    };
  const sub = {
    id: 'sub_1',
    schedule: null,
    items: { data: [{ price: { id: 'price_old' }, current_period_end: 2000 }] },
    ...subscription,
  };
  const stripe = {
    subscriptions: {
      retrieve: record('subscriptions.retrieve', sub),
      update: record('subscriptions.update'),
      cancel: record('subscriptions.cancel'),
    },
    subscriptionSchedules: {
      create: record('subscriptionSchedules.create', {
        id: 'sub_sched_1',
        current_phase: { start_date: 1000, end_date: 2000 },
        phases: [{ start_date: 1000, end_date: 2000, items: [{ price: 'price_old' }] }],
      }),
      retrieve: record('subscriptionSchedules.retrieve', {
        id: 'sub_sched_9',
        current_phase: { start_date: 1000, end_date: 2000 },
        phases: [{ start_date: 1000, end_date: 2000, items: [{ price: { id: 'price_old' } }] }],
        ...existingSchedule,
      }),
      update: record('subscriptionSchedules.update'),
      release: record('subscriptionSchedules.release'),
    },
    customers: { create: record('customers.create', { id: 'cus_1' }) },
    invoicePayments: {
      list: record('invoicePayments.list', {
        data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_9' } }],
      }),
    },
    refunds: { create: record('refunds.create', { id: 're_1' }) },
    paymentIntents: {
      retrieve: record('paymentIntents.retrieve', {
        id: 'pi_9',
        customer: 'cus_9',
        metadata: { uid: 'user-9' },
      }),
    },
    checkout: {
      sessions: { create: record('checkout.sessions.create', { id: 'cs_1', url: 'https://pay' }) },
    },
    billingPortal: {
      sessions: { create: record('billingPortal.sessions.create', { url: 'https://portal' }) },
    },
  };
  return { stripe: stripe as unknown as Stripe, calls };
}

describe('stripeGateway', () => {
  it('cria o cliente com o uid nos metadados e a chave de idempotência', async () => {
    const { stripe, calls } = fakeStripe();
    await expect(
      stripeGateway(stripe).createCustomer('user-1', 'customer:user-1'),
    ).resolves.toEqual({
      id: 'cus_1',
    });
    expect(calls).toEqual([
      ['customers.create', { metadata: { uid: 'user-1' } }, { idempotencyKey: 'customer:user-1' }],
    ]);
  });

  it('cria a sessão de checkout com a chave de idempotência', async () => {
    const { stripe, calls } = fakeStripe();
    const params = { mode: 'payment' } as Stripe.Checkout.SessionCreateParams;
    await expect(stripeGateway(stripe).createCheckoutSession(params, 'k-1')).resolves.toEqual({
      id: 'cs_1',
      url: 'https://pay',
    });
    expect(calls).toEqual([['checkout.sessions.create', params, { idempotencyKey: 'k-1' }]]);
  });

  it('agenda a troca de plano para a renovação: fase atual até o fim do período e o preço novo depois', async () => {
    const { stripe, calls } = fakeStripe();
    await stripeGateway(stripe).scheduleChangeAtRenewal('sub_1', {
      priceId: 'price_new',
      interval: 'year',
    });
    expect(calls).toEqual([
      ['subscriptions.retrieve', 'sub_1'],
      ['subscriptionSchedules.create', { from_subscription: 'sub_1' }],
      [
        'subscriptionSchedules.update',
        'sub_sched_1',
        {
          end_behavior: 'release',
          proration_behavior: 'none',
          phases: [
            { items: [{ price: 'price_old', quantity: 1 }], start_date: 1000, end_date: 2000 },
            {
              items: [{ price: 'price_new', quantity: 1 }],
              duration: { interval: 'year', interval_count: 1 },
            },
          ],
        },
      ],
    ]);
  });

  it('reaproveita o schedule existente ao reagendar', async () => {
    const { stripe, calls } = fakeStripe({ schedule: 'sub_sched_9' });
    await stripeGateway(stripe).scheduleChangeAtRenewal('sub_1', {
      priceId: 'price_new',
      interval: 'month',
    });
    expect(calls.map(([name]) => name)).toEqual([
      'subscriptions.retrieve',
      'subscriptionSchedules.retrieve',
      'subscriptionSchedules.update',
    ]);
    expect(calls[2]?.[1]).toBe('sub_sched_9');
  });

  it('depois de uma troca já vigente (fase ativa é a 2ª), reagenda a partir da fase atual', async () => {
    const { stripe, calls } = fakeStripe(
      { schedule: 'sub_sched_9' },
      {
        current_phase: { start_date: 2000, end_date: 3000 },
        phases: [
          { start_date: 1000, end_date: 2000, items: [{ price: 'price_old' }] },
          { start_date: 2000, end_date: 3000, items: [{ price: 'price_mid' }] },
        ],
      },
    );
    await stripeGateway(stripe).scheduleChangeAtRenewal('sub_1', {
      priceId: 'price_new',
      interval: 'month',
    });
    expect(calls[2]).toEqual([
      'subscriptionSchedules.update',
      'sub_sched_9',
      {
        end_behavior: 'release',
        proration_behavior: 'none',
        phases: [
          { items: [{ price: 'price_mid', quantity: 1 }], start_date: 2000, end_date: 3000 },
          {
            items: [{ price: 'price_new', quantity: 1 }],
            duration: { interval: 'month', interval_count: 1 },
          },
        ],
      },
    ]);
  });

  it('cancelar no fim do período solta o schedule (desfaz troca agendada) antes', async () => {
    const { stripe, calls } = fakeStripe({ schedule: { id: 'sub_sched_9' } });
    await stripeGateway(stripe).setCancelAtPeriodEnd('sub_1', true);
    expect(calls).toEqual([
      ['subscriptions.retrieve', 'sub_1'],
      ['subscriptionSchedules.release', 'sub_sched_9'],
      ['subscriptions.update', 'sub_1', { cancel_at_period_end: true }],
    ]);
  });

  it('desistir da troca agendada solta o schedule', async () => {
    const { stripe, calls } = fakeStripe({ schedule: 'sub_sched_9' });
    await stripeGateway(stripe).clearScheduledChange('sub_1');
    expect(calls).toEqual([
      ['subscriptions.retrieve', 'sub_1'],
      ['subscriptionSchedules.release', 'sub_sched_9'],
    ]);
  });

  it('abre o portal só com o cliente e o retorno', async () => {
    const { stripe, calls } = fakeStripe();
    await expect(
      stripeGateway(stripe).createPortalSession('cus_1', 'https://app/planos'),
    ).resolves.toEqual({ url: 'https://portal' });
    expect(calls).toEqual([
      ['billingPortal.sessions.create', { customer: 'cus_1', return_url: 'https://app/planos' }],
    ]);
  });

  it('cancela na hora a assinatura em vigor', async () => {
    const { stripe, calls } = fakeStripe({ status: 'past_due' });
    await stripeGateway(stripe).cancelSubscriptionNow('sub_1');
    expect(calls).toEqual([
      ['subscriptions.retrieve', 'sub_1'],
      ['subscriptions.cancel', 'sub_1'],
    ]);
  });

  it.each(['canceled', 'incomplete_expired'])(
    'cancelar de novo a assinatura já encerrada (%s) não chama a Stripe',
    async (status) => {
      const { stripe, calls } = fakeStripe({ status });
      await stripeGateway(stripe).cancelSubscriptionNow('sub_1');
      expect(calls).toEqual([['subscriptions.retrieve', 'sub_1']]);
    },
  );
});

describe('pagamentos (#10)', () => {
  it('acha o pagamento da fatura paga', async () => {
    const { stripe, calls } = fakeStripe();
    await expect(stripeGateway(stripe).invoicePaymentIntent('in_1')).resolves.toBe('pi_9');
    expect(calls).toEqual([['invoicePayments.list', { invoice: 'in_1', status: 'paid' }]]);
  });

  it('diz de quem é o pagamento: cliente e uid dos metadados', async () => {
    const { stripe, calls } = fakeStripe();
    await expect(stripeGateway(stripe).paymentIntentOwner('pi_9')).resolves.toEqual({
      customerId: 'cus_9',
      uid: 'user-9',
    });
    expect(calls).toEqual([['paymentIntents.retrieve', 'pi_9']]);
  });

  it('reembolsa o pagamento inteiro com a chave de idempotência', async () => {
    const { stripe, calls } = fakeStripe();
    await stripeGateway(stripe).refundPayment('pi_9', 'refund:abc');
    expect(calls).toEqual([
      [
        'refunds.create',
        { payment_intent: 'pi_9', reason: 'requested_by_customer' },
        { idempotencyKey: 'refund:abc' },
      ],
    ]);
  });
});

describe('lazyStripeGateway', () => {
  it('só lê a chave no primeiro uso e falha fechado sem chave, sem chamar a Stripe', async () => {
    let reads = 0;
    const gateway = lazyStripeGateway(() => {
      reads += 1;
      return '';
    });
    expect(reads).toBe(0);
    await expect(gateway.createPortalSession('cus_1', 'https://x')).rejects.toThrow(
      'STRIPE_SECRET_KEY',
    );
    expect(reads).toBe(1);
  });
});
