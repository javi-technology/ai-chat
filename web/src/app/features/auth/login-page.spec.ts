import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { buttonByText, input, query, type } from '../../../testing/dom';
import { FakeAuthGateway, authError, settle } from '../../../testing/fake-auth-gateway';
import { LoginPage } from './login-page';

async function render(queryParams: Record<string, string> = {}) {
  const auth = new FakeAuthGateway();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap(queryParams) } },
      },
    ],
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(LoginPage);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  return { auth, navigate, fixture, root };
}

describe('LoginPage', () => {
  it('entra com e-mail e senha e vai para o início', async () => {
    const { auth, navigate, fixture, root } = await render();

    type(root, 'input[name="email"]', '  ana@example.com ');
    type(root, 'input[name="password"]', 'segredo1');
    buttonByText(root, 'Entrar').click();
    await settle(fixture);

    expect(auth.signIn).toHaveBeenCalledWith('ana@example.com', 'segredo1');
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('mostra o erro em pt-BR e preserva o que foi digitado', async () => {
    const { auth, navigate, fixture, root } = await render();
    auth.signIn.mockRejectedValueOnce(authError('auth/invalid-credential'));

    type(root, 'input[name="email"]', 'ana@example.com');
    type(root, 'input[name="password"]', 'errada');
    buttonByText(root, 'Entrar').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain('E-mail ou senha incorretos.');
    expect(input(root, 'input[name="email"]').value).toBe('ana@example.com');
    expect(navigate).not.toHaveBeenCalled();
    expect(buttonByText(root, 'Entrar').disabled).toBe(false);
  });

  it('desabilita o botão enquanto entra, para não enviar duas vezes', async () => {
    const { auth, fixture, root } = await render();
    auth.signIn.mockReturnValueOnce(new Promise(() => {}));

    type(root, 'input[name="email"]', 'ana@example.com');
    type(root, 'input[name="password"]', 'segredo1');
    buttonByText(root, 'Entrar').click();
    await settle(fixture);

    expect(buttonByText(root, 'Entrando…').disabled).toBe(true);
  });

  it('mostra o nome do produto no título', async () => {
    const { root } = await render();

    expect(query(root, 'h1').textContent).toBe('Entrar no javi-chat');
  });

  it('avisa que a conta foi excluída', async () => {
    const { root } = await render({ deleted: '1' });

    expect(query(root, '[role="status"]').textContent).toContain(
      'Sua conta do javi-chat foi excluída. Seu login continua valendo nos outros apps.',
    );
  });

  it('tem links para cadastro e recuperação de senha', async () => {
    const { root } = await render();

    expect(query(root, 'a[href="/signup"]').textContent).toContain('Criar conta');
    expect(query(root, 'a[href="/forgot-password"]').textContent).toContain('Esqueci a senha');
  });
});
