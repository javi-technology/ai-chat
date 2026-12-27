import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApiRequestError } from '../api/account-api';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';
import { FULL_REPORT } from '../../../testing/monthly-report';
import { ReportsApi } from './reports-api';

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
  return { api: TestBed.inject(ReportsApi), http: TestBed.inject(HttpTestingController) };
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ReportsApi (#136)', () => {
  it('lê o relatório do mês com o ID token', async () => {
    const { api, http } = setup();
    const result = api.report('2026-11');
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/admin/reports/monthly/2026-11');
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('Authorization')).toBe('Bearer id-token');
    req.flush(FULL_REPORT);
    expect(await result).toEqual(FULL_REPORT);
  });

  it('grava os quatro parâmetros do mês, com null como "sem dado"', async () => {
    const { api, http } = setup();
    const parameters = {
      brlPerUsdE4: 54_000,
      openrouterFeeBps: 0,
      paymentFeeBps: null,
      taxBps: 600,
    };
    const result = api.saveParameters('2026-11', parameters);
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/admin/reports/monthly/2026-11/parameters');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual(parameters);
    req.flush({ month: '2026-11', parameters });
    expect(await result).toEqual(parameters);
  });

  it('recusa resposta fora do contrato', async () => {
    const { api, http } = setup();
    const result = api.report('2026-11');
    await flushMicrotasks();
    http.expectOne('https://api.test/admin/reports/monthly/2026-11').flush({ month: '2026-11' });
    await expect(result).rejects.toBeInstanceOf(ApiRequestError);
  });

  it('devolve o 403 do contrato', async () => {
    const { api, http } = setup();
    const result = api.report('2026-11');
    await flushMicrotasks();
    http
      .expectOne('https://api.test/admin/reports/monthly/2026-11')
      .flush(
        { code: 'FORBIDDEN', message: 'Acesso restrito a administradores do javi-chat.' },
        { status: 403, statusText: 'Forbidden' },
      );
    await expect(result).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });
});
