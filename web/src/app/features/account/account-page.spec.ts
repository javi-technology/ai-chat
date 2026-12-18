import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AccountApi, ApiRequestError } from '../../core/api/account-api';
import { BillingApi } from '../../core/billing/billing-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { buttonByText, input, query, type } from '../../../testing/dom';
import {
  FakeAuthGateway,
  VERIFIED_USER,
  authError,
  settle,
} from '../../../testing/fake-auth-gateway';
import { AccountPage } from './account-page';

async function render(provider: 'password' | 'google.com' = 'password', billingEnabled = false) {
  const auth = new FakeAuthGateway();
  auth.state.set({ ...VERIFIED_USER, signInProvider: provider });
  const api = { deleteAccount: vi.fn(() => Promise.resolve()) };
  const confirm = vi.spyOn(window, 'confirm');
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      { provide: AccountApi, useValue: api },
      {
        provide: BillingApi,
        useValue: { status: () => Promise.resolve({ enabled: billingEnabled }) },
      },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(AccountPage);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  return { auth, api, confirm, navigate, fixture, root };
}

async function openDialog(fixture: { whenStable: () => Promise<unknown> }, root: HTMLElement) {
  buttonByText(root, 'Excluir conta').click();
  await settle(fixture);
}

describe('AccountPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mostra o link de planos só com a cobrança ligada (#10)', async () => {
    const off = await render('password', false);
    expect(off.root.querySelector('a[href="/planos"]')).toBeNull();
    TestBed.resetTestingModule();

    const on = await render('password', true);
    await settle(on.fixture);
    expect(on.root.querySelector('a[href="/planos"]')?.textContent).toContain('Planos e pagamento');
  });

  it('mostra o e-mail da conta', async () => {
    const { root } = await render();

    expect(root.textContent).toContain('ana@example.com');
  });

  it('diz que a exclusão apaga os dados do javi-chat', async () => {
    const { root } = await render();

    expect(root.textContent).toContain('seus dados do javi-chat na hora');
  });

  it('abre o modal customizado explicando o que é apagado, sem window.confirm', async () => {
    const { api, confirm, fixture, root } = await render();

    await openDialog(fixture, root);

    const dialog = query(root, '[role="dialog"]');
    expect(dialog.textContent).toContain('Excluir sua conta?');
    expect(dialog.textContent).toContain('conversas');
    expect(dialog.textContent).toContain('não pode ser desfeita');
    expect(dialog.textContent).toContain('Seu login é compartilhado com outros apps');
    expect(dialog.textContent).toContain('o celular confirmado');
    expect(dialog.textContent).toContain('Você sai do javi-chat neste aparelho');
    expect(dialog.textContent).toContain('outros apps continuam conectados');
    expect(dialog.textContent).toContain('como usuário novo do javi-chat');
    expect(dialog.textContent).not.toContain('sem saldo');
    expect(dialog.textContent).toContain('A recarga não usada não volta');
    expect(dialog.textContent).toContain(
      'a franquia do plano só é liberada de novo no período seguinte',
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(api.deleteAccount).not.toHaveBeenCalled();
  });

  it('cancelar fecha o modal sem excluir', async () => {
    const { api, fixture, root } = await render();
    await openDialog(fixture, root);

    buttonByText(root, 'Cancelar').click();
    await settle(fixture);

    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(api.deleteAccount).not.toHaveBeenCalled();
  });

  it('reautentica com a senha, exclui, sai e avisa no login', async () => {
    const { auth, api, navigate, fixture, root } = await render();
    await openDialog(fixture, root);

    type(root, 'input[name="password"]', 'segredo1');
    buttonByText(root, 'Excluir definitivamente').click();
    await settle(fixture);

    expect(auth.reauthenticate).toHaveBeenCalledWith('segredo1');
    expect(api.deleteAccount).toHaveBeenCalled();
    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login?deleted=1');
  });

  it('exige a senha antes de excluir conta de e-mail e senha', async () => {
    const { auth, fixture, root } = await render();
    await openDialog(fixture, root);

    buttonByText(root, 'Excluir definitivamente').click();
    await settle(fixture);

    expect(auth.reauthenticate).not.toHaveBeenCalled();
    expect(query(root, '[role="dialog"] [role="alert"]').textContent).toContain(
      'Digite sua senha para confirmar.',
    );
  });

  it('reautentica conta do Google pelo popup, sem campo de senha', async () => {
    const { auth, api, fixture, root } = await render('google.com');
    await openDialog(fixture, root);

    expect(root.querySelector('input[name="password"]')).toBeNull();
    buttonByText(root, 'Excluir definitivamente').click();
    await settle(fixture);

    expect(auth.reauthenticate).toHaveBeenCalledWith();
    expect(api.deleteAccount).toHaveBeenCalled();
  });

  it('mantém o modal e a senha quando a reautenticação falha', async () => {
    const { auth, api, fixture, root } = await render();
    auth.reauthenticate.mockRejectedValueOnce(authError('auth/invalid-credential'));
    await openDialog(fixture, root);

    type(root, 'input[name="password"]', 'errada');
    buttonByText(root, 'Excluir definitivamente').click();
    await settle(fixture);

    expect(api.deleteAccount).not.toHaveBeenCalled();
    expect(query(root, '[role="dialog"] [role="alert"]').textContent).toContain(
      'E-mail ou senha incorretos.',
    );
    expect(input(root, 'input[name="password"]').value).toBe('errada');
  });

  it('mostra a recusa da API (mensagem em andamento) sem sair da conta', async () => {
    const { auth, api, fixture, root } = await render();
    api.deleteAccount.mockRejectedValueOnce(
      new ApiRequestError(
        'ACCOUNT_DELETION_BLOCKED',
        'Há uma mensagem sendo processada. Tente excluir a conta de novo em instantes.',
        409,
      ),
    );
    await openDialog(fixture, root);

    type(root, 'input[name="password"]', 'segredo1');
    buttonByText(root, 'Excluir definitivamente').click();
    await settle(fixture);

    expect(query(root, '[role="dialog"] [role="alert"]').textContent).toContain(
      'Tente excluir a conta de novo em instantes.',
    );
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(buttonByText(root, 'Excluir definitivamente').disabled).toBe(false);
  });

  it('permite sair da conta', async () => {
    const { auth, navigate, fixture, root } = await render();

    buttonByText(root, 'Sair').click();
    await settle(fixture);

    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login');
  });
});
