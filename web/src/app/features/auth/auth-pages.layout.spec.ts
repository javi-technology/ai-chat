import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { buttonByText, query, type } from '../../../testing/dom';
import { FakeAuthGateway, authError, settle } from '../../../testing/fake-auth-gateway';
import {
  THEMES,
  VIEWPORTS,
  expectInsideViewport,
  expectNoHorizontalOverflow,
  expectReadableTitle,
  useTheme,
  useViewport,
} from '../../../testing/layout';
import { LoginPage } from './login-page';
import { SignupPage } from './signup-page';

async function render(page: Type<unknown>) {
  const auth = new FakeAuthGateway();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AuthGateway, useValue: auth }],
  });
  const fixture = TestBed.createComponent(page);
  await settle(fixture);
  return { auth, fixture, root: fixture.nativeElement as HTMLElement };
}

describe.each(VIEWPORTS)('login e cadastro em $width px', (viewport) => {
  beforeEach(() => useViewport(viewport));
  afterEach(() => useTheme('light'));

  it('login cabe na largura, também com a mensagem de erro', async () => {
    const { auth, fixture, root } = await render(LoginPage);
    expectNoHorizontalOverflow({ tela: query(root, 'main') });

    auth.signIn.mockRejectedValueOnce(authError('auth/invalid-credential'));
    type(root, 'input[name="email"]', `${'nome.muito.longo.'.repeat(6)}@example.com`);
    type(root, 'input[name="password"]', 'segredo1');
    buttonByText(root, 'Entrar').click();
    await settle(fixture);

    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport({
      erro: query(root, '[role="alert"]'),
      'campo de e-mail': query(root, 'input[name="email"]'),
      'botão Entrar': buttonByText(root, 'Entrar'),
      'link Esqueci a senha': query(root, 'a[href="/forgot-password"]'),
    });
  });

  it('cadastro cabe na largura, também com a mensagem de erro', async () => {
    const { fixture, root } = await render(SignupPage);
    expectNoHorizontalOverflow({ tela: query(root, 'main') });

    buttonByText(root, 'Criar conta').click();
    await settle(fixture);

    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport({
      erro: query(root, '[role="alert"]'),
      'campo de senha': query(root, 'input[name="password"]'),
      'aceite dos termos': query(root, 'label[for="terms"]'),
      'botão Criar conta': buttonByText(root, 'Criar conta'),
    });
  });

  it.each(THEMES)('títulos legíveis no tema %s', async (theme) => {
    await useTheme(theme);
    for (const page of [LoginPage, SignupPage]) {
      const { root } = await render(page);
      expectReadableTitle(query(root, 'h1'));
      TestBed.resetTestingModule();
    }
  });
});
