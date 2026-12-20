import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AccountApi } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { buttonByText, query } from '../../../testing/dom';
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

async function render(email: string) {
  const auth = new FakeAuthGateway();
  auth.state.set({ ...VERIFIED_USER, email });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      { provide: AccountApi, useValue: {} },
      // Cobrança ligada: o link de planos (#10) entra no layout medido.
      { provide: BillingApi, useValue: { status: () => Promise.resolve({ enabled: true }) } },
    ],
  });
  const fixture = TestBed.createComponent(AccountPage);
  await settle(fixture);
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe.each(VIEWPORTS)('conta em $width px', (viewport) => {
  beforeEach(() => useViewport(viewport));
  afterEach(() => useTheme('light'));

  it('cabe na largura, também com o modal de exclusão aberto', async () => {
    const { fixture, root } = await render('ana@example.com');
    expectNoHorizontalOverflow({ tela: query(root, 'main') });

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

  it('e-mail longo quebra a linha em vez de estourar', async () => {
    const { root } = await render('maria.aparecida.dos.santos.oliveira@empresa-exemplo.com.br');

    expectNoHorizontalOverflow({ tela: query(root, 'main') });
    expectInsideViewport({ 'e-mail': query(root, 'strong') });
  });

  it.each(THEMES)('título legível no tema %s', async (theme) => {
    await useTheme(theme);
    const { root } = await render('ana@example.com');

    expectReadableTitle(query(root, 'h1'));
  });
});
