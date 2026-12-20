import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import type { BillingStatus, CheckoutRequest } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { BillingApi } from '../../core/billing/billing-api';
import { buttonByText, type } from '../../../testing/dom';
import { settle } from '../../../testing/fake-auth-gateway';
import { PlansPage, REDIRECT } from './plans-page';

const PLANS: BillingStatus['plans'] = [
  {
    planId: 'plus',
    label: 'Plus',
    priceBrlCents: 3000,
    annualPriceBrlCents: 30_000,
    allowancePoints: 5000,
  },
  {
    planId: 'pro',
    label: 'Pro',
    priceBrlCents: 9000,
    annualPriceBrlCents: 90_000,
    allowancePoints: 16_000,
  },
];

const FREE: BillingStatus = {
  enabled: true,
  planId: 'free',
  planSource: 'free',
  plans: PLANS,
  subscription: null,
};

const SUBSCRIPTION: NonNullable<BillingStatus['subscription']> = {
  planId: 'plus',
  interval: 'month',
  status: 'active',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: '2027-02-10T15:00:00.000Z',
  graceEndsAt: null,
  scheduledChange: null,
};

const SUBSCRIBED: BillingStatus = {
  ...FREE,
  planId: 'plus',
  planSource: 'stripe',
  subscription: SUBSCRIPTION,
};

/** Corpo do último checkout pedido à API. */
function lastCheckout(api: {
  checkout: { mock: { calls: unknown[][] } };
}): Record<string, unknown> {
  return api.checkout.mock.calls.at(-1)?.[0] as Record<string, unknown>;
}

/** Texto sem os espaços inquebráveis do Intl (R$ 30,00). */
function text(root: HTMLElement): string {
  return root.textContent.replace(/\s+/g, ' ');
}

async function render(status: BillingStatus, query: Record<string, string> = {}) {
  const api = {
    status: vi.fn(() => Promise.resolve(status)),
    checkout: vi.fn<(request: CheckoutRequest) => Promise<string>>(() =>
      Promise.resolve('https://checkout.stripe.com/c/x'),
    ),
    changePlan: vi.fn((): Promise<BillingStatus> => Promise.resolve(status)),
    cancel: vi.fn((): Promise<BillingStatus> => Promise.resolve(status)),
    resume: vi.fn((): Promise<BillingStatus> => Promise.resolve(status)),
    portal: vi.fn(() => Promise.resolve('https://billing.stripe.com/p/x')),
  };
  const redirect = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: BillingApi, useValue: api },
      { provide: REDIRECT, useValue: redirect },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap(query) } },
      },
    ],
  });
  const fixture = TestBed.createComponent(PlansPage);
  await settle(fixture);
  return { api, redirect, fixture, root: fixture.nativeElement as HTMLElement };
}

describe('PlansPage (#10)', () => {
  describe('Voltar (#113)', () => {
    function back(root: HTMLElement): HTMLAnchorElement {
      return root.querySelector<HTMLAnchorElement>('[data-testid="back-link"]') ?? fail();
    }
    function fail(): never {
      throw new Error('link de voltar não encontrado');
    }

    it('sem origem (link direto ou volta do checkout), volta a Minha conta', async () => {
      const { root } = await render(FREE);
      expect(back(root).getAttribute('href')).toBe('/account');
      expect(back(root).textContent.trim()).toBe('Voltar para Minha conta');
    });

    it('quem chegou pelo menu do chat volta ao chat', async () => {
      const { root } = await render(FREE, { de: 'chat' });
      expect(back(root).getAttribute('href')).toBe('/');
      expect(back(root).textContent.trim()).toBe('Voltar ao chat');
    });

    it('origem desconhecida volta a Minha conta', async () => {
      const { root } = await render(FREE, { de: 'https://exemplo.com' });
      expect(back(root).getAttribute('href')).toBe('/account');
      expect(back(root).textContent.trim()).toBe('Voltar para Minha conta');
    });
  });

  it('mostra os planos com os preços mensais e, no anual, 12 meses pelo preço de 10', async () => {
    const { fixture, root } = await render(FREE);

    expect(text(root)).toContain('R$ 30,00/mês');
    expect(text(root)).toContain('R$ 90,00/mês');
    expect(text(root)).toContain('5.000 pontos por mês');

    buttonByText(root, 'Anual').click();
    await settle(fixture);

    expect(text(root)).toContain('R$ 300,00/ano');
    expect(text(root)).toContain('R$ 900,00/ano');
    expect(text(root)).toContain('12 meses pelo preço de 10, pagos de uma vez.');
  });

  it('assinatura incompleta (primeiro pagamento sem concluir) não conta: oferece assinar de novo', async () => {
    const { root } = await render({
      ...FREE,
      subscription: { ...SUBSCRIPTION, status: 'incomplete' },
    });

    expect(text(root)).not.toContain('Seu plano:');
    expect(root.querySelectorAll('button[data-action="subscribe"]')).toHaveLength(2);
  });

  it('troca agendada: "Desfazer troca agendada" volta ao plano e período atuais', async () => {
    const { api, fixture, root } = await render({
      ...SUBSCRIBED,
      subscription: { ...SUBSCRIPTION, scheduledChange: { planId: 'pro', interval: 'year' } },
    });

    buttonByText(root, 'Desfazer troca agendada').click();
    await settle(fixture);

    expect(api.changePlan).toHaveBeenCalledWith({ planId: 'plus', interval: 'month' });
  });

  it.each(['past_due', 'unpaid'] as const)(
    'em %s não oferece troca de plano (só atualizar o cartão)',
    async (status) => {
      const { root } = await render({
        ...SUBSCRIBED,
        subscription: { ...SUBSCRIPTION, status, graceEndsAt: '2027-01-17T15:00:00.000Z' },
      });

      expect(text(root)).not.toContain('Mudar para');
      expect(text(root)).toContain('Atualizar cartão');
    },
  );

  it('com a cobrança desligada, avisa e não oferece compra', async () => {
    const { root } = await render({ ...FREE, enabled: false });

    expect(text(root)).toContain('Assinaturas e recargas ainda não estão disponíveis');
    expect(root.querySelectorAll('button[data-action="subscribe"]')).toHaveLength(0);
    expect(root.querySelector('#top-up-amount')).toBeNull();
  });

  it('assina pelo checkout da Stripe, com requestId novo, e redireciona', async () => {
    const { api, redirect, fixture, root } = await render(FREE);

    buttonByText(root, 'Anual').click();
    await settle(fixture);
    buttonByText(root, 'Assinar Pro').click();
    await settle(fixture);

    expect(lastCheckout(api)).toMatchObject({
      kind: 'subscription',
      planId: 'pro',
      interval: 'year',
    });
    expect(lastCheckout(api)['requestId']).toMatch(/^[0-9a-f-]{36}$/);
    expect(redirect).toHaveBeenCalledWith('https://checkout.stripe.com/c/x');
  });

  it('quem veio do chat (#113) leva a origem ao checkout, para voltar ao chat', async () => {
    const { api, fixture, root } = await render(FREE, { de: 'chat' });

    buttonByText(root, 'Assinar Pro').click();
    await settle(fixture);
    expect(lastCheckout(api)).toMatchObject({ kind: 'subscription', origin: 'chat' });

    type(root, '#top-up-amount', '25');
    buttonByText(root, 'Recarregar').click();
    await settle(fixture);
    expect(lastCheckout(api)).toMatchObject({ kind: 'top_up', origin: 'chat' });
  });

  it('sem origem do chat (#113), o checkout não leva origem', async () => {
    const { api, fixture, root } = await render(FREE, { de: 'https://exemplo.com' });

    buttonByText(root, 'Assinar Pro').click();
    await settle(fixture);
    expect(lastCheckout(api)).not.toHaveProperty('origin');
  });

  it('assinante vê o plano e a renovação, agenda troca e cancela para a renovação', async () => {
    const { api, fixture, root } = await render(SUBSCRIBED);

    expect(text(root)).toContain('Seu plano: Plus (mensal)');
    expect(text(root)).toContain('Renova em 10/02/2027');
    expect(root.querySelectorAll('button[data-action="subscribe"]')).toHaveLength(0);

    api.changePlan.mockResolvedValue({
      ...SUBSCRIBED,
      subscription: {
        ...SUBSCRIPTION,
        scheduledChange: { planId: 'pro', interval: 'month' },
      },
    });
    buttonByText(root, 'Mudar para Pro na renovação').click();
    await settle(fixture);
    expect(api.changePlan).toHaveBeenCalledWith({ planId: 'pro', interval: 'month' });
    expect(text(root)).toContain('Muda para Pro (mensal) na renovação');

    api.cancel.mockResolvedValue({
      ...SUBSCRIBED,
      subscription: { ...SUBSCRIPTION, cancelAtPeriodEnd: true },
    });
    buttonByText(root, 'Cancelar assinatura').click();
    await settle(fixture);
    expect(text(root)).toContain('Cancelada: o acesso continua até 10/02/2027');
    expect(buttonByText(root, 'Retomar assinatura')).toBeTruthy();
  });

  it('quem veio do chat (#113) leva a origem ao portal; sem origem, corpo vazio', async () => {
    const past = {
      ...SUBSCRIBED,
      subscription: {
        ...SUBSCRIPTION,
        status: 'past_due' as const,
        graceEndsAt: '2027-01-17T15:00:00.000Z',
      },
    };
    const fromChat = await render(past, { de: 'chat' });
    buttonByText(fromChat.root, 'Atualizar cartão').click();
    await settle(fromChat.fixture);
    expect(fromChat.api.portal).toHaveBeenLastCalledWith({ origin: 'chat' });

    TestBed.resetTestingModule();
    const direct = await render(past);
    buttonByText(direct.root, 'Atualizar cartão').click();
    await settle(direct.fixture);
    expect(direct.api.portal).toHaveBeenLastCalledWith({});
  });

  it('em carência, avisa o prazo e abre o portal para trocar o cartão', async () => {
    const { api, redirect, fixture, root } = await render({
      ...SUBSCRIBED,
      subscription: {
        ...SUBSCRIPTION,
        status: 'past_due',
        graceEndsAt: '2027-01-17T15:00:00.000Z',
      },
    });

    expect(text(root)).toContain('O pagamento não passou');
    expect(text(root)).toContain('17/01/2027');
    buttonByText(root, 'Atualizar cartão').click();
    await settle(fixture);
    expect(api.portal).toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('https://billing.stripe.com/p/x');
  });

  it('recarga avulsa: valor livre em reais vira centavos no checkout (cartão ou Pix)', async () => {
    const { api, redirect, fixture, root } = await render(FREE);

    type(root, '#top-up-amount', '25,50');
    buttonByText(root, 'Recarregar').click();
    await settle(fixture);

    expect(lastCheckout(api)).toMatchObject({ kind: 'top_up', amountBrlCents: 2550 });
    expect(lastCheckout(api)['requestId']).toMatch(/^[0-9a-f-]{36}$/);
    expect(redirect).toHaveBeenCalled();
  });

  it('recusa valor de recarga inválido sem chamar a API', async () => {
    const { api, fixture, root } = await render(FREE);

    type(root, '#top-up-amount', 'abc');
    buttonByText(root, 'Recarregar').click();
    await settle(fixture);

    expect(api.checkout).not.toHaveBeenCalled();
    expect(text(root)).toContain('Digite um valor em reais');
  });

  it.each(['9,99', '500,01'])(
    'recusa recarga de %s, fora da faixa de R$ 10,00 a R$ 500,00, sem chamar a API',
    async (value) => {
      const { api, fixture, root } = await render(FREE);
      expect(text(root)).toContain('De R$ 10,00 a R$ 500,00');

      type(root, '#top-up-amount', value);
      buttonByText(root, 'Recarregar').click();
      await settle(fixture);

      expect(api.checkout).not.toHaveBeenCalled();
      expect(text(root)).toContain('A recarga precisa ser de R$ 10,00 a R$ 500,00.');
    },
  );

  it('mostra o erro da API', async () => {
    const { api, fixture, root } = await render(FREE);
    api.checkout.mockRejectedValue(
      new ApiRequestError('ALREADY_SUBSCRIBED', 'Você já tem uma assinatura.', 409),
    );

    buttonByText(root, 'Assinar Plus').click();
    await settle(fixture);

    expect(text(root)).toContain('Você já tem uma assinatura.');
  });

  it('na volta do checkout, avisa que o pagamento está sendo confirmado', async () => {
    const { root } = await render(FREE, { checkout: 'sucesso' });
    expect(text(root)).toContain('Pagamento recebido');
  });
});
