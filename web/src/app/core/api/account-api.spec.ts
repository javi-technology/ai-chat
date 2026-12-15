import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { APP_ENVIRONMENT } from '../environment';
import { AuthGateway } from '../auth/auth-gateway';
import { AccountApi, ApiRequestError } from './account-api';

const PROFILE = {
  termsVersion: 'termos-v1',
  privacyVersion: 'privacidade-v1',
  termsAcceptedAt: '2026-12-03T12:00:00.000Z',
  planId: 'free' as const,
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
  return { api: TestBed.inject(AccountApi), http: TestBed.inject(HttpTestingController) };
}

/** O token é obtido de forma assíncrona antes da requisição sair. */
async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AccountApi', () => {
  it('busca o perfil com o ID token no cabeçalho', async () => {
    const { api, http } = setup();

    const result = api.getProfile();
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/me');
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('Authorization')).toBe('Bearer id-token');
    req.flush(PROFILE);

    expect(await result).toEqual(PROFILE);
  });

  it('devolve null quando o perfil não existe (404 PROFILE_NOT_FOUND)', async () => {
    const { api, http } = setup();

    const result = api.getProfile();
    await flushMicrotasks();
    http
      .expectOne('https://api.test/me')
      .flush(
        { code: 'PROFILE_NOT_FOUND', message: 'Conta ainda não cadastrada no javi-chat.' },
        { status: 404, statusText: 'Not Found' },
      );

    expect(await result).toBeNull();
  });

  it('cria o perfil com o aceite dos termos', async () => {
    const { api, http } = setup();

    const result = api.createProfile();
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/me');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ termsAccepted: true });
    req.flush(PROFILE, { status: 201, statusText: 'Created' });

    expect(await result).toEqual(PROFILE);
  });

  it('exclui a conta e expõe code e message do erro de negócio', async () => {
    const { api, http } = setup();

    const result = api.deleteAccount();
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/me');
    expect(req.request.method).toBe('DELETE');
    req.flush(
      { code: 'ACCOUNT_DELETION_BLOCKED', message: 'Há uma mensagem sendo processada.' },
      { status: 409, statusText: 'Conflict' },
    );

    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({
      code: 'ACCOUNT_DELETION_BLOCKED',
      message: 'Há uma mensagem sendo processada.',
    });
  });

  it('usa mensagem genérica em falha de rede ou 5xx', async () => {
    const { api, http } = setup();

    const result = api.deleteAccount();
    await flushMicrotasks();
    http.expectOne('https://api.test/me').error(new ProgressEvent('error'));

    await expect(result).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      message: 'Não foi possível falar com o servidor. Tente de novo.',
    });
  });
});
