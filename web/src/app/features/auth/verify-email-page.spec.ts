import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthEmailApi } from '../../core/api/auth-email-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { buttonByText, query } from '../../../testing/dom';
import { FakeAuthGateway, VERIFIED_USER, settle } from '../../../testing/fake-auth-gateway';
import { VerifyEmailPage } from './verify-email-page';

async function render() {
  const auth = new FakeAuthGateway();
  auth.state.set({ ...VERIFIED_USER, emailVerified: false });
  const api = { sendVerificationEmail: vi.fn(() => Promise.resolve()) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      { provide: AuthEmailApi, useValue: api },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(VerifyEmailPage);
  await fixture.whenStable();
  return { api, auth, navigate, fixture, root: fixture.nativeElement as HTMLElement };
}

describe('VerifyEmailPage', () => {
  it('pede a confirmação do e-mail da conta', async () => {
    const { root } = await render();

    expect(root.textContent).toContain('ana@example.com');
  });

  it('reenvia o e-mail de verificação pela chatApi', async () => {
    const { api, fixture, root } = await render();

    buttonByText(root, 'Reenviar e-mail').click();
    await settle(fixture);

    expect(api.sendVerificationEmail).toHaveBeenCalled();
    expect(query(root, '[role="status"]').textContent).toContain('Enviamos um novo link.');
  });

  it('segue para o início quando o e-mail já foi confirmado', async () => {
    const { auth, navigate, fixture, root } = await render();
    auth.reloadUser.mockImplementationOnce(() => {
      auth.state.set(VERIFIED_USER);
      return Promise.resolve();
    });

    buttonByText(root, 'Já confirmei').click();
    await settle(fixture);

    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('avisa quando o e-mail ainda não foi confirmado', async () => {
    const { navigate, fixture, root } = await render();

    buttonByText(root, 'Já confirmei').click();
    await settle(fixture);

    expect(navigate).not.toHaveBeenCalled();
    expect(query(root, '[role="alert"]').textContent).toContain(
      'Seu e-mail ainda não foi confirmado.',
    );
  });

  it('mostra o limite de reenvios com a mensagem da API', async () => {
    const { api, fixture, root } = await render();
    api.sendVerificationEmail.mockRejectedValueOnce(
      new ApiRequestError('RATE_LIMITED', 'Muitas solicitações. Tente de novo em instantes.', 429),
    );

    buttonByText(root, 'Reenviar e-mail').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain('Muitas solicitações.');
  });

  it('permite sair', async () => {
    const { auth, navigate, fixture, root } = await render();

    buttonByText(root, 'Sair').click();
    await settle(fixture);

    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login');
  });
});
