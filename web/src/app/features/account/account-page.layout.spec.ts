import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AccountApi } from '../../core/api/account-api';
import { AuthGateway, type SessionUser } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { buttonByText, query, required } from '../../../testing/dom';
import { FakeAuthGateway, VERIFIED_USER, settle } from '../../../testing/fake-auth-gateway';
import {
  THEMES,
  VIEWPORTS,
  expectInsideViewport,
  expectNoHorizontalOverflow,
  expectReadableTitle,
  useTheme,
  useViewport,
} from '../../../testing/layout';
import { AccountPage } from './account-page';

/** E-mail de 60+ caracteres sem ponto de quebra natural no meio. */
const LONG_EMAIL = 'maria.aparecida.dos.santos.oliveira.pereira@empresa-exemplo.com.br';

interface Options {
  user?: SessionUser | null | undefined;
  /** Papel da equipe (#136). */
  role?: 'admin' | null;
  /** Promessa do status da cobrança; ligada por padrão. */
  billing?: Promise<{ enabled: boolean }>;
}

async function render(email: string, options: Options = {}) {
  const auth = new FakeAuthGateway();
  auth.state.set('user' in options ? options.user : { ...VERIFIED_USER, email });
  auth.staffRole.mockResolvedValue(options.role ?? null);
  const billing = options.billing ?? Promise.resolve({ enabled: true });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      { provide: AccountApi, useValue: {} },
      // Cobrança ligada: o cartão Assinatura (#10, #115) entra no layout medido.
      { provide: BillingApi, useValue: { status: () => billing } },
    ],
  });
  const fixture = TestBed.createComponent(AccountPage);
  await settle(fixture);
  return { auth, fixture, root: fixture.nativeElement as HTMLElement };
}

interface Deferred {
  promise: Promise<{ enabled: boolean }>;
  resolve: (status: { enabled: boolean }) => void;
  reject: (error: Error) => void;
}

/** Status da cobrança que o teste resolve ou recusa quando quiser. */
function deferred(): Deferred {
  let resolve: Deferred['resolve'] = () => undefined;
  let reject: Deferred['reject'] = () => undefined;
  const promise = new Promise<{ enabled: boolean }>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function linkByText(root: ParentNode, label: string): HTMLAnchorElement {
  return required(
    Array.from(root.querySelectorAll('a')).find((a) => a.textContent.trim() === label),
    `link "${label}"`,
  );
}

/** Links e botões de ação da tela, cada um com alvo de toque de 44 px. */
function actions(root: HTMLElement): Record<string, HTMLElement> {
  return {
    'Voltar ao chat': linkByText(root, 'Voltar ao chat'),
    Sair: buttonByText(root, 'Sair'),
    'Planos e pagamento': linkByText(root, 'Planos e pagamento'),
    'Excluir conta': buttonByText(root, 'Excluir conta'),
  };
}

function expectTouchTargets(targets: Record<string, HTMLElement>): void {
  for (const [name, element] of Object.entries(targets)) {
    expect
      .soft(element.getBoundingClientRect().height, `${name}: altura`)
      .toBeGreaterThanOrEqual(44);
  }
}

describe.each(VIEWPORTS)('conta em $width px', (viewport) => {
  beforeEach(async () => {
    localStorage.clear();
    await useViewport(viewport);
  });
  afterEach(async () => {
    localStorage.clear();
    await useTheme('light');
  });

  it('cabe na largura, também com o modal de exclusão aberto', async () => {
    const { fixture, root } = await render('ana@example.com');
    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport(actions(root));

    buttonByText(root, 'Excluir conta').click();
    await settle(fixture);

    const dialog = query(root, '[role="dialog"]');
    expectNoHorizontalOverflow({ tela: query(root, 'main'), modal: dialog });
    expectInsideViewport({
      modal: dialog,
      'campo de senha': query(dialog, 'input[name="password"]'),
      'botão Cancelar': buttonByText(dialog, 'Cancelar'),
      'botão de confirmar': buttonByText(dialog, 'Excluir definitivamente'),
    });
  });

  it('e-mail de 60+ caracteres quebra a linha, também com o modal aberto', async () => {
    expect(LONG_EMAIL.length).toBeGreaterThanOrEqual(60);
    const { fixture, root } = await render(LONG_EMAIL);
    const email = query(root, '[data-testid="account-email"]');
    expect(email.textContent.trim()).toBe(LONG_EMAIL);

    expectNoHorizontalOverflow({ tela: query(root, 'main'), 'e-mail': email });
    expectInsideViewport({ 'e-mail': email, ...actions(root) });

    buttonByText(root, 'Excluir conta').click();
    await settle(fixture);

    const dialog = query(root, '[role="dialog"]');
    expectNoHorizontalOverflow({ tela: query(root, 'main'), modal: dialog, 'e-mail': email });
    expectInsideViewport({
      'e-mail': email,
      modal: dialog,
      'botão Cancelar': buttonByText(dialog, 'Cancelar'),
      'botão de confirmar': buttonByText(dialog, 'Excluir definitivamente'),
    });
  });

  it.each(THEMES)('admin: o cartão Administração cabe, no tema %s (#136)', async (theme) => {
    await useTheme(theme);
    const { root } = await render('ana@example.com', { role: 'admin' });
    const link = linkByText(root, 'Relatório mensal');

    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport({ ...actions(root), 'Relatório mensal': link });
    expectTouchTargets({ 'Relatório mensal': link });
  });

  it('links e botões de ação com alvo de toque de 44 px', async () => {
    const { root } = await render('ana@example.com');

    expectTouchTargets(actions(root));
  });

  it('o alvo de 44 px vem do min-h-11 (mutação: sem ele, o teste de alvo falha)', async () => {
    const { root } = await render('ana@example.com');

    for (const [name, element] of Object.entries(actions(root))) {
      expect(element.classList, name).toContain('min-h-11');
      element.classList.remove('min-h-11');
      expect(element.getBoundingClientRect().height, `${name} sem min-h-11`).toBeLessThan(44);
    }
  });

  it('Excluir conta não muda de altura entre carregando e carregado', async () => {
    const { auth, fixture, root } = await render('', { user: undefined });
    const topWhileLoading = buttonByText(root, 'Excluir conta').getBoundingClientRect().top;

    auth.state.set(VERIFIED_USER);
    await settle(fixture);

    const top = buttonByText(root, 'Excluir conta').getBoundingClientRect().top;
    expect(Math.abs(top - topWhileLoading)).toBeLessThanOrEqual(1);
  });

  it('Excluir conta não muda de altura quando o status da cobrança chega', async () => {
    let resolve: (status: { enabled: boolean }) => void = () => undefined;
    const billing = new Promise<{ enabled: boolean }>((done) => (resolve = done));
    const { fixture, root } = await render(LONG_EMAIL, { billing });
    expect(root.querySelector('[data-testid="billing-placeholder"]')).not.toBeNull();
    const topWhilePending = buttonByText(root, 'Excluir conta').getBoundingClientRect().top;

    resolve({ enabled: true });
    await settle(fixture);

    expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
    const top = buttonByText(root, 'Excluir conta').getBoundingClientRect().top;
    expect(Math.abs(top - topWhilePending)).toBeLessThanOrEqual(1);
  });

  it.each([
    [
      'desligada',
      (done: Deferred) => {
        done.resolve({ enabled: false });
      },
    ],
    [
      'com erro',
      (done: Deferred) => {
        done.reject(new Error('falhou'));
      },
    ],
  ] as const)(
    'com a dica de que o cartão não aparece, Excluir conta fica parado com a cobrança %s',
    async (_label, finish) => {
      localStorage.setItem(`javi-chat.billing-card.${VERIFIED_USER.uid}`, 'hidden');
      const done = deferred();
      const { fixture, root } = await render('ana@example.com', { billing: done.promise });
      expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
      const topWhilePending = buttonByText(root, 'Excluir conta').getBoundingClientRect().top;

      finish(done);
      await settle(fixture);

      expect(root.querySelector('a[href="/planos"]')).toBeNull();
      const top = buttonByText(root, 'Excluir conta').getBoundingClientRect().top;
      expect(Math.abs(top - topWhilePending)).toBeLessThanOrEqual(1);
    },
  );

  it.each(THEMES)('títulos e Zona de perigo legíveis no tema %s', async (theme) => {
    await useTheme(theme);
    const { root } = await render('ana@example.com');

    expectReadableTitle(query(root, 'h1'));
    for (const heading of Array.from(root.querySelectorAll<HTMLElement>('main h2'))) {
      expectReadableTitle(heading);
    }
    expectReadableTitle(buttonByText(root, 'Excluir conta'));
  });

  it.each(THEMES)('carregando e indisponível cabem na largura no tema %s', async (theme) => {
    await useTheme(theme);
    const loading = await render('', { user: undefined });
    expectNoHorizontalOverflow({ tela: query(loading.root, 'main') });
    expectInsideViewport(actions(loading.root));
    TestBed.resetTestingModule();

    const empty = await render('', { user: null });
    expectNoHorizontalOverflow({ tela: query(empty.root, 'main') });
    expectInsideViewport(actions(empty.root));
  });
});
