import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import type { BillingStatus } from '@ai-chat/shared';
import { BillingApi } from '../../core/billing/billing-api';
import { buttonByText, query, required } from '../../../testing/dom';
import { settle } from '../../../testing/fake-auth-gateway';
import {
  THEMES,
  VIEWPORTS,
  expectInsideViewport,
  expectNoHorizontalOverflow,
  expectReadableTitle,
  useTheme,
  useViewport,
} from '../../../testing/layout';
import { PlansPage } from './plans-page';

const STATUS: BillingStatus = {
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
    {
      planId: 'pro',
      label: 'Pro',
      priceBrlCents: 9000,
      annualPriceBrlCents: 90_000,
      allowancePoints: 16_000,
    },
  ],
  subscription: {
    planId: 'plus',
    interval: 'month',
    status: 'past_due',
    cancelAtPeriodEnd: false,
    currentPeriodEnd: '2027-02-10T15:00:00.000Z',
    graceEndsAt: '2027-01-17T15:00:00.000Z',
    scheduledChange: { planId: 'pro', interval: 'year' },
  },
};

/** O aviso do anual com o texto da #118 (12 meses pelo preço de 10). */
function annualNote(root: HTMLElement): HTMLElement {
  return required(
    [...root.querySelectorAll<HTMLElement>('p')].find(
      (p) => p.textContent.trim() === '12 meses pelo preço de 10, pagos de uma vez.',
    ),
    'aviso do anual',
  );
}

async function render(status: BillingStatus) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: BillingApi, useValue: { status: () => Promise.resolve(status) } },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap({ checkout: 'sucesso' }) } },
      },
    ],
  });
  const fixture = TestBed.createComponent(PlansPage);
  await settle(fixture);
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe.each(VIEWPORTS)('planos em $width px (#10)', (viewport) => {
  beforeEach(() => useViewport(viewport));
  afterEach(() => useTheme('light'));

  it('assinante em carência: tudo cabe na largura', async () => {
    const { root } = await render(STATUS);
    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport({
      'botão Atualizar cartão': buttonByText(root, 'Atualizar cartão'),
      'botão Cancelar': buttonByText(root, 'Cancelar assinatura'),
      'campo da recarga': query(root, '#top-up-amount'),
      'link de voltar': query(root, '[data-testid="back-link"]'),
    });
  });

  it('Free no anual: os cartões e os botões de assinar cabem na largura', async () => {
    const { fixture, root } = await render({ ...STATUS, planId: 'free', subscription: null });
    buttonByText(root, 'Anual').click();
    await settle(fixture);
    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport({
      'Assinar Plus': buttonByText(root, 'Assinar Plus'),
      'Assinar Pro': buttonByText(root, 'Assinar Pro'),
      'aviso do anual': annualNote(root),
    });
  });

  it.each(THEMES)('título legível no tema %s', async (theme) => {
    await useTheme(theme);
    const { root } = await render(STATUS);
    expectReadableTitle(query(root, 'h1'));
  });
});
