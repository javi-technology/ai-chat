import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthEmailApi } from '../../core/api/auth-email-api';
import { buttonByText, input, query, type } from '../../../testing/dom';
import { settle } from '../../../testing/fake-auth-gateway';
import { ForgotPasswordPage } from './forgot-password-page';

const SENT = 'Se houver uma conta com este e-mail, enviamos um link para criar uma nova senha.';

async function render() {
  const api = {
    sendPasswordReset: vi.fn<(email: string) => Promise<void>>(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AuthEmailApi, useValue: api }],
  });
  const fixture = TestBed.createComponent(ForgotPasswordPage);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  type(root, 'input[name="email"]', ' ana@example.com ');
  return { api, fixture, root };
}

describe('ForgotPasswordPage', () => {
  it('pede o link de nova senha à chatApi', async () => {
    const { api, fixture, root } = await render();

    buttonByText(root, 'Enviar link').click();
    await settle(fixture);

    expect(api.sendPasswordReset).toHaveBeenCalledWith('ana@example.com');
    expect(query(root, '[role="status"]').textContent).toContain(SENT);
  });

  it('mostra o limite de tentativas como erro, com a mensagem da API', async () => {
    const { api, fixture, root } = await render();
    api.sendPasswordReset.mockRejectedValueOnce(
      new ApiRequestError('RATE_LIMITED', 'Muitas solicitações. Tente de novo em instantes.', 429),
    );

    buttonByText(root, 'Enviar link').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain('Muitas solicitações.');
    expect(root.querySelector('[role="status"]')).toBeNull();
  });

  it('mostra falha de rede como erro e preserva o e-mail digitado', async () => {
    const { api, fixture, root } = await render();
    api.sendPasswordReset.mockRejectedValueOnce(
      new ApiRequestError(
        'NETWORK_ERROR',
        'Não foi possível falar com o servidor. Tente de novo.',
        0,
      ),
    );

    buttonByText(root, 'Enviar link').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain('Não foi possível falar');
    // O jsdom já apara o valor de `type="email"`.
    expect(input(root, 'input[name="email"]').value).toBe('ana@example.com');
  });
});
