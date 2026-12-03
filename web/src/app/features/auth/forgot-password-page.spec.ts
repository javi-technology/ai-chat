import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { buttonByText, query, type } from '../../../testing/dom';
import { FakeAuthGateway, authError, settle } from '../../../testing/fake-auth-gateway';
import { ForgotPasswordPage } from './forgot-password-page';

const SENT = 'Se houver uma conta com este e-mail, enviamos um link para criar uma nova senha.';

async function render() {
  const auth = new FakeAuthGateway();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AuthGateway, useValue: auth }],
  });
  const fixture = TestBed.createComponent(ForgotPasswordPage);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  type(root, 'input[name="email"]', ' ana@example.com ');
  return { auth, fixture, root };
}

describe('ForgotPasswordPage', () => {
  it('envia o link de nova senha', async () => {
    const { auth, fixture, root } = await render();

    buttonByText(root, 'Enviar link').click();
    await settle(fixture);

    expect(auth.sendPasswordReset).toHaveBeenCalledWith('ana@example.com');
    expect(query(root, '[role="status"]').textContent).toContain(SENT);
  });

  it('não revela se o e-mail tem conta', async () => {
    const { auth, fixture, root } = await render();
    auth.sendPasswordReset.mockRejectedValueOnce(authError('auth/user-not-found'));

    buttonByText(root, 'Enviar link').click();
    await settle(fixture);

    expect(query(root, '[role="status"]').textContent).toContain(SENT);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('mostra falha de rede como erro', async () => {
    const { auth, fixture, root } = await render();
    auth.sendPasswordReset.mockRejectedValueOnce(authError('auth/network-request-failed'));

    buttonByText(root, 'Enviar link').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain('Sem conexão.');
  });
});
