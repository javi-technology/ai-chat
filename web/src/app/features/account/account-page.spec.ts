import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AccountApi, ApiRequestError } from '../../core/api/account-api';
import { BillingApi } from '../../core/billing/billing-api';
import { AuthGateway, type SessionUser, type StaffRole } from '../../core/auth/auth-gateway';
import { buttonByText, input, query, required, type } from '../../../testing/dom';
import {
  FakeAuthGateway,
  VERIFIED_USER,
  authError,
  settle,
} from '../../../testing/fake-auth-gateway';
import { AccountPage } from './account-page';

interface RenderOptions {
  provider?: 'password' | 'google.com';
  /** `pending` deixa o status da cobrança sem resposta; `error` o recusa. */
  billing?:
    | boolean
    | 'pending'
    | 'error'
    | Promise<{ enabled: boolean }>
    | (() => Promise<{ enabled: boolean }>);
  /** Estado do Auth: `undefined` carregando, `null` indisponível. */
  user?: SessionUser | null | undefined;
  /** Papel da equipe no token (#136). */
  role?: StaffRole | null;
}

async function render(
  provider: 'password' | 'google.com' = 'password',
  billingEnabled: RenderOptions['billing'] = false,
  options: Pick<RenderOptions, 'user' | 'role'> = {},
) {
  const auth = new FakeAuthGateway();
  auth.state.set('user' in options ? options.user : { ...VERIFIED_USER, signInProvider: provider });
  auth.staffRole.mockResolvedValue(options.role ?? null);
  const api = { deleteAccount: vi.fn(() => Promise.resolve()) };
  const confirm = vi.spyOn(window, 'confirm');
  const status = vi.fn(() => {
    if (typeof billingEnabled === 'function') return billingEnabled();
    if (billingEnabled instanceof Promise) return billingEnabled;
    if (billingEnabled === 'pending') return new Promise<never>(() => undefined);
    if (billingEnabled === 'error') return Promise.reject(new Error('falhou'));
    return Promise.resolve({ enabled: billingEnabled });
  });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: auth },
      { provide: AccountApi, useValue: api },
      { provide: BillingApi, useValue: { status } },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(AccountPage);
  await settle(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { auth, api, confirm, navigate, fixture, root, status };
}

/** Cartão (`section`) cujo `h2`, apontado pelo `aria-labelledby`, tem o texto. */
function card(root: HTMLElement, title: string): HTMLElement {
  return required(
    Array.from(root.querySelectorAll<HTMLElement>('section')).find((section) => {
      const id = section.getAttribute('aria-labelledby');
      const heading = id ? root.querySelector(`[id="${id}"]`) : null;
      return heading?.tagName === 'H2' && heading.textContent.trim() === title;
    }),
    `cartão "${title}"`,
  );
}

/** Pares `termo: valor` da lista de definição do cartão. */
function definitions(section: HTMLElement): Record<string, string> {
  const result: Record<string, string> = {};
  for (const dt of Array.from(section.querySelectorAll('dl dt'))) {
    const dd = dt.nextElementSibling;
    result[dt.textContent.trim()] = dd?.textContent.trim() ?? '';
  }
  return result;
}

async function openDialog(fixture: { whenStable: () => Promise<unknown> }, root: HTMLElement) {
  buttonByText(root, 'Excluir conta').click();
  await settle(fixture);
}

/** Chave da dica, por usuário, de se o cartão Assinatura apareceu (#115). */
const HINT_KEY = `javi-chat.billing-card.${VERIFIED_USER.uid}`;

describe('AccountPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('mostra o link de planos só com a cobrança ligada (#10)', async () => {
    const off = await render('password', false);
    expect(off.root.querySelector('a[href="/planos"]')).toBeNull();
    TestBed.resetTestingModule();

    const on = await render('password', true);
    await settle(on.fixture);
    expect(on.root.querySelector('a[href="/planos"]')?.textContent).toContain('Planos e pagamento');
  });

  it('mostra o relatório mensal só para o admin (#136)', async () => {
    const { root } = await render('password', false, { role: 'admin' });

    const link = query(card(root, 'Administração'), 'a[href="/admin/relatorio-mensal"]');
    expect(link.textContent.trim()).toBe('Relatório mensal');
  });

  it('descarta o papel atrasado na troca de conta A → B → A (#136)', async () => {
    const pending: ((role: StaffRole | null) => void)[] = [];
    const { auth, fixture, root } = await render('password', false);
    auth.staffRole.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const userA = VERIFIED_USER;
    const userB = { ...VERIFIED_USER, uid: 'bia', email: 'bia@example.com' };

    auth.state.set(userB);
    await settle(fixture);
    auth.state.set(userA);
    await settle(fixture);
    expect(pending).toHaveLength(2);
    // A atual responde primeiro; a de B (admin) chega por último.
    pending[1]?.(null);
    await settle(fixture);
    pending[0]?.('admin');
    await settle(fixture);

    expect(root.querySelector('a[href="/admin/relatorio-mensal"]')).toBeNull();
  });

  it('descarta a resposta antiga da mesma conta depois de A → B → A (#136)', async () => {
    const pending: ((role: StaffRole | null) => void)[] = [];
    const { auth, fixture, root } = await render('password', false, { user: null });
    auth.staffRole.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const userA = VERIFIED_USER;
    const userB = { ...VERIFIED_USER, uid: 'bia', email: 'bia@example.com' };

    for (const user of [userA, userB, userA]) {
      auth.state.set(user);
      await settle(fixture);
    }
    expect(pending).toHaveLength(3);
    // A (atual) diz que não é admin; o pedido antigo de A chega por último.
    pending[2]?.(null);
    pending[1]?.('admin');
    await settle(fixture);
    pending[0]?.('admin');
    await settle(fixture);

    expect(root.querySelector('a[href="/admin/relatorio-mensal"]')).toBeNull();
  });

  it.each([null, 'support'] as const)(
    'esconde o relatório mensal do papel %s (#136)',
    async (role) => {
      const { root } = await render('password', false, { role });

      expect(root.querySelector('a[href="/admin/relatorio-mensal"]')).toBeNull();
      expect(root.textContent).not.toContain('Administração');
    },
  );

  it('topo com "Voltar ao chat" para / e o h1 direto no main', async () => {
    const { root } = await render();

    const back = required(
      Array.from(root.querySelectorAll('a')).find((a) => a.textContent.trim() === 'Voltar ao chat'),
      'link Voltar ao chat',
    );
    expect(back.getAttribute('href')).toBe('/');
    expect(back.classList).toContain('min-h-11');
    expect(query(root, 'main > h1').textContent.trim()).toBe('Minha conta');
  });

  it('cartão Perfil e acesso com e-mail, login e verificação, e o Sair dentro', async () => {
    const { root } = await render();

    const profile = card(root, 'Perfil e acesso');
    expect(definitions(profile)).toEqual({
      'E-mail': 'ana@example.com',
      Login: 'E-mail e senha',
      'Verificação do e-mail': 'Verificado',
    });
    expect(profile.getAttribute('aria-busy')).not.toBe('true');
    expect(profile.contains(buttonByText(root, 'Sair'))).toBe(true);
    expect(profile.querySelector('dd')?.className).toContain('[overflow-wrap:anywhere]');
    expect(profile.querySelector('dd')?.className).toContain('min-w-0');
  });

  it('mostra o login pelo Google e o e-mail não verificado', async () => {
    const { root } = await render('google.com', false, {
      user: { ...VERIFIED_USER, signInProvider: 'google.com', emailVerified: false },
    });

    expect(definitions(card(root, 'Perfil e acesso'))).toMatchObject({
      Login: 'Google',
      'Verificação do e-mail': 'Não verificado',
    });
  });

  it('carregando: mesmas linhas com placeholder, aria-busy e sem texto solto', async () => {
    const { auth, navigate, fixture, root } = await render('password', false, {
      user: undefined,
    });

    const profile = card(root, 'Perfil e acesso');
    expect(profile.getAttribute('aria-busy')).toBe('true');
    expect(Object.keys(definitions(profile))).toEqual(['E-mail', 'Login', 'Verificação do e-mail']);
    expect(profile.querySelectorAll('dd [data-testid="skeleton"]')).toHaveLength(3);
    expect(root.textContent).not.toContain('Carregando');
    expect(root.textContent).not.toContain('Dados da conta indisponíveis');

    buttonByText(root, 'Sair').click();
    await settle(fixture);
    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login');

    buttonByText(root, 'Excluir conta').click();
    await settle(fixture);
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('indisponível (user null): avisa, mostra "—" no e-mail e mantém o Sair', async () => {
    const { auth, fixture, root } = await render('password', false, { user: null });

    const profile = card(root, 'Perfil e acesso');
    expect(profile.textContent).toContain('Dados da conta indisponíveis no momento.');
    expect(definitions(profile)['E-mail']).toBe('—');
    expect(profile.getAttribute('aria-busy')).not.toBe('true');
    expect(profile.querySelector('[data-testid="skeleton"]')).toBeNull();

    buttonByText(root, 'Sair').click();
    await settle(fixture);
    expect(auth.signOut).toHaveBeenCalled();
  });

  it('sem e-mail na sessão: avisa e mostra "—" no e-mail', async () => {
    const { root } = await render('password', false, { user: { ...VERIFIED_USER, email: null } });

    const profile = card(root, 'Perfil e acesso');
    expect(profile.textContent).toContain('Dados da conta indisponíveis no momento.');
    expect(definitions(profile)['E-mail']).toBe('—');
    expect(definitions(profile)['Login']).toBe('E-mail e senha');
  });

  it('cobrança ligada: cartão Assinatura com o link, sem plano nem pontos', async () => {
    const { root } = await render('password', true);

    const billing = card(root, 'Assinatura');
    const link = query(billing, 'a[href="/planos"]');
    expect(link.textContent.trim()).toBe('Planos e pagamento');
    expect(link.classList).toContain('min-h-11');
    expect(billing.textContent).not.toMatch(/pontos|Plano (Free|Plus|Pro)/);
    expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
  });

  it('cobrança pendente: placeholder do cartão Assinatura, sem o link', async () => {
    const { root } = await render('password', 'pending');

    const placeholder = query(root, '[data-testid="billing-placeholder"]');
    expect(placeholder.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('a[href="/planos"]')).toBeNull();
  });

  it('placeholder sem h2 invisível: o título vira um p com o mesmo estilo', async () => {
    const { root } = await render('password', 'pending');

    const placeholder = query(root, '[data-testid="billing-placeholder"]');
    expect(placeholder.querySelector('h2, [id]')).toBeNull();
    const title = query(placeholder, 'p.text-lg.font-semibold');
    expect(title.textContent.trim()).toBe('Assinatura');
  });

  it.each([
    ['sem dica', null],
    ['com a dica de que aparece', 'shown'],
  ] as const)('cobrança pendente %s: reserva a altura', async (_label, hint) => {
    if (hint) localStorage.setItem(HINT_KEY, hint);
    const { root } = await render('password', 'pending');

    expect(root.querySelector('[data-testid="billing-placeholder"]')).not.toBeNull();
  });

  it('cobrança pendente com a dica de que não aparece: sem placeholder', async () => {
    localStorage.setItem(HINT_KEY, 'hidden');
    const { root } = await render('password', 'pending');

    expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
    expect(root.querySelector('a[href="/planos"]')).toBeNull();
  });

  it('a dica é de cada usuário', async () => {
    localStorage.setItem('javi-chat.billing-card.outra-pessoa', 'hidden');
    const { root } = await render('password', 'pending');

    expect(root.querySelector('[data-testid="billing-placeholder"]')).not.toBeNull();
  });

  it.each([
    ['ligada', true, 'shown'],
    ['desligada', false, 'hidden'],
  ] as const)('cobrança %s grava a dica do usuário', async (_label, billing, hint) => {
    await render('password', billing);

    expect(localStorage.getItem(HINT_KEY)).toBe(hint);
  });

  it('erro do status não grava dica', async () => {
    localStorage.setItem(HINT_KEY, 'shown');
    await render('password', 'error');

    expect(localStorage.getItem(HINT_KEY)).toBe('shown');
    localStorage.clear();
    TestBed.resetTestingModule();

    await render('password', 'error');
    expect(localStorage.getItem(HINT_KEY)).toBeNull();
  });

  describe('sessão que muda com o status da cobrança pendente', () => {
    const USER_B: SessionUser = { ...VERIFIED_USER, uid: 'bruno', email: 'bruno@example.com' };
    const KEY_B = `javi-chat.billing-card.${USER_B.uid}`;

    interface Deferred {
      promise: Promise<{ enabled: boolean }>;
      resolve: (status: { enabled: boolean }) => void;
      reject: (error: Error) => void;
    }

    function deferredStatus(): Deferred {
      let resolve: Deferred['resolve'] = () => undefined;
      let reject: Deferred['reject'] = () => undefined;
      const promise = new Promise<{ enabled: boolean }>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      return { promise, resolve, reject };
    }

    /** Um status pendente por chamada, na ordem em que a tela os pede. */
    function statusQueue() {
      const calls: Deferred[] = [];
      const next = () => {
        const call = deferredStatus();
        calls.push(call);
        return call.promise;
      };
      return { calls, next };
    }

    const finishA = [
      [
        'ligada',
        (call: Deferred) => {
          call.resolve({ enabled: true });
        },
      ],
      [
        'desligada',
        (call: Deferred) => {
          call.resolve({ enabled: false });
        },
      ],
      [
        'com erro',
        (call: Deferred) => {
          call.reject(new Error('falhou'));
        },
      ],
    ] as const;

    it.each(finishA)(
      'A→B com a resposta %s de A: B volta a pending pela dica dele e pede o próprio status',
      async (_label, finish) => {
        localStorage.setItem(KEY_B, 'hidden');
        const queue = statusQueue();
        const { auth, fixture, root, status } = await render('password', queue.next);
        expect(root.querySelector('[data-testid="billing-placeholder"]')).not.toBeNull();

        auth.state.set(USER_B);
        await settle(fixture);
        // Dica de B: o cartão não costuma aparecer, então não reserva.
        expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
        expect(status).toHaveBeenCalledTimes(2);

        const [callA] = queue.calls;
        finish(required(callA));
        await settle(fixture);

        expect(root.querySelector('a[href="/planos"]')).toBeNull();
        expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
        expect(localStorage.getItem(HINT_KEY)).toBeNull();
        expect(localStorage.getItem(KEY_B)).toBe('hidden');
        expect(status).toHaveBeenCalledTimes(2);
      },
    );

    it('A→B: B termina carregado com o próprio status e grava a própria dica', async () => {
      const queue = statusQueue();
      const { auth, fixture, root, status } = await render('password', queue.next);

      auth.state.set(USER_B);
      await settle(fixture);
      const [callA, callB] = queue.calls;
      required(callA).resolve({ enabled: false });
      required(callB).resolve({ enabled: true });
      await settle(fixture);

      expect(card(root, 'Assinatura').querySelector('a[href="/planos"]')).not.toBeNull();
      expect(localStorage.getItem(KEY_B)).toBe('shown');
      expect(localStorage.getItem(HINT_KEY)).toBeNull();
      expect(status).toHaveBeenCalledTimes(2);
    });

    it('uma chamada de status() por uid, mesmo com o mesmo usuário emitido de novo', async () => {
      const queue = statusQueue();
      const { auth, fixture, status } = await render('password', queue.next);

      auth.state.set({ ...VERIFIED_USER });
      await settle(fixture);
      expect(status).toHaveBeenCalledTimes(1);

      auth.state.set(USER_B);
      await settle(fixture);
      auth.state.set({ ...USER_B });
      await settle(fixture);
      expect(status).toHaveBeenCalledTimes(2);
    });

    it('logout com o status pendente: cobrança desligada, sem nova chamada nem dica', async () => {
      const queue = statusQueue();
      const { auth, fixture, root, status } = await render('password', queue.next);

      auth.state.set(null);
      await settle(fixture);
      expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();

      required(queue.calls[0]).resolve({ enabled: true });
      await settle(fixture);

      expect(status).toHaveBeenCalledTimes(1);
      expect(localStorage.length).toBe(0);
      expect(root.querySelector('a[href="/planos"]')).toBeNull();
      expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
    });

    describe('resposta no mesmo tick da troca, antes do effect', () => {
      it('A→B: a resposta de A não grava dica nem chega a B', async () => {
        localStorage.setItem(KEY_B, 'hidden');
        const queue = statusQueue();
        const { auth, fixture, root, status } = await render('password', queue.next);
        const setItem = vi.spyOn(Storage.prototype, 'setItem');

        auth.state.set(USER_B);
        required(queue.calls[0]).resolve({ enabled: true });
        await settle(fixture);

        expect(setItem).not.toHaveBeenCalled();
        expect(localStorage.getItem(HINT_KEY)).toBeNull();
        expect(localStorage.getItem(KEY_B)).toBe('hidden');
        expect(root.querySelector('a[href="/planos"]')).toBeNull();
        expect(status).toHaveBeenCalledTimes(2);
      });

      it('A→null: a resposta de A não grava dica depois do logout', async () => {
        const queue = statusQueue();
        const { auth, fixture, root, status } = await render('password', queue.next);
        const setItem = vi.spyOn(Storage.prototype, 'setItem');

        auth.state.set(null);
        required(queue.calls[0]).resolve({ enabled: true });
        await settle(fixture);

        expect(setItem).not.toHaveBeenCalled();
        expect(localStorage.length).toBe(0);
        expect(root.querySelector('a[href="/planos"]')).toBeNull();
        expect(status).toHaveBeenCalledTimes(1);
      });

      it('A→null com erro de A: nada muda além da cobrança desligada', async () => {
        const queue = statusQueue();
        const { auth, fixture, root } = await render('password', queue.next);

        auth.state.set(null);
        required(queue.calls[0]).reject(new Error('falhou'));
        await settle(fixture);

        expect(localStorage.length).toBe(0);
        expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
      });

      it('undefined→A: a resposta vale para A e grava a dica dele', async () => {
        const queue = statusQueue();
        const { auth, fixture, root, status } = await render('password', queue.next, {
          user: undefined,
        });

        auth.state.set(VERIFIED_USER);
        required(queue.calls[0]).resolve({ enabled: true });
        await settle(fixture);

        expect(card(root, 'Assinatura').querySelector('a[href="/planos"]')).not.toBeNull();
        expect(localStorage.getItem(HINT_KEY)).toBe('shown');
        expect(status).toHaveBeenCalledTimes(1);
      });
    });

    it('Auth undefined→A: a resposta vale para A, com uma chamada só', async () => {
      const queue = statusQueue();
      const { auth, fixture, root, status } = await render('password', queue.next, {
        user: undefined,
      });

      auth.state.set(VERIFIED_USER);
      await settle(fixture);
      required(queue.calls[0]).resolve({ enabled: true });
      await settle(fixture);

      expect(card(root, 'Assinatura').querySelector('a[href="/planos"]')).not.toBeNull();
      expect(localStorage.getItem(HINT_KEY)).toBe('shown');
      expect(status).toHaveBeenCalledTimes(1);
    });
  });

  it('localStorage indisponível: reserva a altura e a tela segue funcionando', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    const pending = await render('password', 'pending');
    expect(pending.root.querySelector('[data-testid="billing-placeholder"]')).not.toBeNull();
    TestBed.resetTestingModule();

    const on = await render('password', true);
    expect(card(on.root, 'Assinatura').querySelector('a[href="/planos"]')).not.toBeNull();
  });

  it.each([
    ['desligada', false],
    ['com erro', 'error'],
  ] as const)('cobrança %s: sem cartão Assinatura nem placeholder', async (_label, billing) => {
    const { root } = await render('password', billing);

    expect(root.querySelector('a[href="/planos"]')).toBeNull();
    expect(root.querySelector('[data-testid="billing-placeholder"]')).toBeNull();
    expect(root.textContent).not.toContain('Assinatura');
  });

  it('Zona de perigo: cartão Excluir conta separado, com o botão que abre o modal', async () => {
    const { fixture, root } = await render();

    const danger = card(root, 'Excluir conta');
    expect(danger.classList).toContain('border-danger');
    expect(danger.classList).toContain('bg-danger-soft');
    expect(danger.contains(buttonByText(root, 'Sair'))).toBe(false);
    const button = buttonByText(danger, 'Excluir conta');
    expect(button.classList).toContain('min-h-11');
    button.click();
    await settle(fixture);
    expect(query(root, '[role="dialog"]').textContent).toContain('Excluir sua conta?');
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
