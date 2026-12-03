import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { APP_ENVIRONMENT } from '../environment';
import { AuthGateway } from '../auth/auth-gateway';
import { ApiRequestError } from './account-api';
import { AuthEmailApi } from './auth-email-api';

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
  return { api: TestBed.inject(AuthEmailApi), http: TestBed.inject(HttpTestingController) };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AuthEmailApi', () => {
  it('pede o e-mail de nova senha à chatApi, sem login', async () => {
    const { api, http } = setup();

    const result = api.sendPasswordReset('ana@example.com');
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/auth/password-reset');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ email: 'ana@example.com' });
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush(null, { status: 204, statusText: 'No Content' });

    await expect(result).resolves.toBeUndefined();
  });

  it('pede o reenvio da verificação com o ID token no cabeçalho', async () => {
    const { api, http } = setup();

    const result = api.sendVerificationEmail();
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/auth/verification-email');
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('Authorization')).toBe('Bearer id-token');
    req.flush(null, { status: 204, statusText: 'No Content' });

    await expect(result).resolves.toBeUndefined();
  });

  it('devolve o 429 RATE_LIMITED com a mensagem da API', async () => {
    const { api, http } = setup();

    const result = api.sendPasswordReset('ana@example.com');
    await flushMicrotasks();
    http
      .expectOne('https://api.test/auth/password-reset')
      .flush(
        { code: 'RATE_LIMITED', message: 'Muitas solicitações. Tente de novo em instantes.' },
        { status: 429, statusText: 'Too Many Requests' },
      );

    await expect(result).rejects.toEqual(
      new ApiRequestError('RATE_LIMITED', 'Muitas solicitações. Tente de novo em instantes.', 429),
    );
  });
});
