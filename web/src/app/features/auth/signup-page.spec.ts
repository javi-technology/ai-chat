import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { TermsAcceptance } from '../../core/auth/terms-acceptance';
import { buttonByText, check, query, type } from '../../../testing/dom';
import { FakeAuthGateway, authError, settle } from '../../../testing/fake-auth-gateway';
import { SignupPage } from './signup-page';

async function render() {
  const auth = new FakeAuthGateway();
  const terms = { markPending: vi.fn(), isPending: vi.fn(), clear: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      { provide: TermsAcceptance, useValue: terms },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(SignupPage);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  type(root, 'input[name="email"]', 'ana@example.com');
  type(root, 'input[name="password"]', 'segredo1');
  return { auth, terms, navigate, fixture, root };
}

describe('SignupPage', () => {
  it('mostra o nome do produto no título', async () => {
    const { root } = await render();

    expect(query(root, 'h1').textContent).toBe('Criar conta no javi-chat');
  });

  it('mostra o aceite dos termos e da política sem texto jurídico próprio', async () => {
    const { root } = await render();

    expect(query(root, 'label[for="terms"]').textContent.trim()).toBe(
      'Li e aceito os Termos de uso e a Política de privacidade.',
    );
  });

  it('não cadastra sem o aceite dos termos', async () => {
    const { auth, fixture, root } = await render();

    buttonByText(root, 'Criar conta').click();
    await settle(fixture);

    expect(auth.signUp).not.toHaveBeenCalled();
    expect(query(root, '[role="alert"]').textContent).toContain(
      'Aceite os termos de uso e a política de privacidade para continuar.',
    );
  });

  it('cadastra, guarda o aceite e leva para a verificação de e-mail', async () => {
    const { auth, terms, navigate, fixture, root } = await render();

    check(root, 'input[name="terms"]');
    buttonByText(root, 'Criar conta').click();
    await settle(fixture);

    expect(auth.signUp).toHaveBeenCalledWith('ana@example.com', 'segredo1');
    expect(terms.markPending).toHaveBeenCalledWith('ana');
    expect(navigate).toHaveBeenCalledWith('/verify-email');
  });

  it('mostra o erro do cadastro em pt-BR', async () => {
    const { auth, fixture, root } = await render();
    auth.signUp.mockRejectedValueOnce(authError('auth/email-already-in-use'));

    check(root, 'input[name="terms"]');
    buttonByText(root, 'Criar conta').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain(
      'Já existe uma conta com este e-mail.',
    );
  });
});
