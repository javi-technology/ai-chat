import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import type { BillingStatus } from '@ai-chat/shared';
import { ApiRequestError } from '../api/account-api';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';
import { BillingApi } from './billing-api';

const STATUS: BillingStatus = {
  enabled: true,
  planId: 'free',
  planSource: 'free',
  plans: [
    {
      planId: 'plus',
      label: 'Plus',
      priceBrlCents: 3000,
      annualPriceBrlCents: 33_000,
      allowancePoints: 5000,
    },
  ],
  subscription: null,
};

function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      {
        provide: APP_ENVIRONMENT,
        useValue: { apiBaseUrl: 'https://api.test', firebase: {}, useEmulators: false },
      },
      { provide: AuthGateway, useValue: { idToken: () => Promise.resolve('id-token') } },
    ],
  });
  return { api: TestBed.inject(BillingApi), http: TestBed.inject(HttpTestingController) };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('BillingApi (#10)', () => {
  it('lê o status da cobrança com o ID token', async () => {
    const { api, http } = setup();
    const result = api.status();
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/billing');
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('Authorization')).toBe('Bearer id-token');
    req.flush(STATUS);
    expect(await result).toEqual(STATUS);
  });

  it('abre o checkout e devolve a URL da Stripe', async () => {
    const { api, http } = setup();
    const body = {
      kind: 'subscription' as const,
      planId: 'plus' as const,
      interval: 'month' as const,
      requestId: '3f1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f',
    };
    const result = api.checkout(body);
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/billing/checkout');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual(body);
    req.flush({ url: 'https://checkout.stripe.com/c/x' });
    expect(await result).toBe('https://checkout.stripe.com/c/x');
  });

  it('troca, cancela, retoma e abre o portal pelas rotas da assinatura', async () => {
    const { api, http } = setup();
    const calls: [Promise<unknown>, string, object][] = [
      [api.changePlan({ planId: 'pro', interval: 'year' }), 'subscription/change', STATUS],
      [api.cancel(), 'subscription/cancel', STATUS],
      [api.resume(), 'subscription/resume', STATUS],
      [api.portal(), 'portal', { url: 'https://billing.stripe.com/p/x' }],
    ];
    await flushMicrotasks();
    for (const [, path, response] of calls) {
      const req = http.expectOne(`https://api.test/billing/${path}`);
      expect(req.request.method).toBe('POST');
      req.flush(response);
    }
    const [change, , , portal] = await Promise.all(calls.map(([result]) => result));
    expect(change).toEqual(STATUS);
    expect(portal).toBe('https://billing.stripe.com/p/x');
  });

  it('portal leva a origem do chat no corpo (#113)', async () => {
    const { api, http } = setup();
    const result = api.portal({ origin: 'chat' });
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/billing/portal');
    expect(req.request.body).toEqual({ origin: 'chat' });
    req.flush({ url: 'https://billing.stripe.com/p/x' });
    expect(await result).toBe('https://billing.stripe.com/p/x');
  });

  it('converte o erro do contrato', async () => {
    const { api, http } = setup();
    const result = api.cancel();
    await flushMicrotasks();
    http
      .expectOne('https://api.test/billing/subscription/cancel')
      .flush(
        { code: 'NO_SUBSCRIPTION', message: 'Você não tem assinatura ativa.' },
        { status: 409, statusText: 'Conflict' },
      );
    await expect(result).rejects.toEqual(
      new ApiRequestError('NO_SUBSCRIPTION', 'Você não tem assinatura ativa.', 409),
    );
  });
});
