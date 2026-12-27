import type { Auth, User } from 'firebase/auth';
import { FirebaseAuthGateway, type FirebaseAuthSdk } from './firebase-auth-gateway';

function fakeUser(overrides: Partial<User> = {}): User {
  return {
    uid: 'ana',
    email: 'ana@example.com',
    emailVerified: false,
    phoneNumber: null,
    providerData: [{ providerId: 'password' }],
    reload: vi.fn(() => Promise.resolve()),
    getIdToken: vi.fn(() => Promise.resolve('id-token')),
    ...overrides,
  } as unknown as User;
}

function setup(user: User | null = null) {
  const recaptcha = { clear: vi.fn() };
  const confirmation = {
    confirm: vi.fn<(code: string) => Promise<{ user: User | null }>>(() =>
      Promise.resolve({ user }),
    ),
  };
  let listener: ((user: User | null) => void) | undefined;
  const auth = { currentUser: user } as unknown as Auth & { currentUser: User | null };
  const sdk = {
    onAuthStateChanged: vi.fn((_auth: Auth, next: (user: User | null) => void) => {
      listener = next;
      return () => {};
    }),
    createUserWithEmailAndPassword: vi.fn(() => Promise.resolve({ user: fakeUser() })),
    signInWithEmailAndPassword: vi.fn(() => Promise.resolve({ user: fakeUser() })),
    signOut: vi.fn(() => Promise.resolve()),
    sendEmailVerification: vi.fn(() => Promise.resolve()),
    reauthenticateWithCredential: vi.fn(() => Promise.resolve()),
    reauthenticateWithPopup: vi.fn(() => Promise.resolve()),
    emailCredential: vi.fn((email: string, password: string) => ({ email, password })),
    recaptchaVerifier: vi.fn(() => recaptcha),
    linkWithPhoneNumber: vi.fn(() => Promise.resolve(confirmation)),
    googleProvider: vi.fn(() => ({ providerId: 'google.com' })),
  } as unknown as FirebaseAuthSdk;
  const gateway = new FirebaseAuthGateway(auth, sdk);
  return {
    gateway,
    sdk,
    auth,
    recaptcha,
    confirmation,
    emit: (next: User | null) => {
      auth.currentUser = next;
      listener?.(next);
    },
  };
}

describe('FirebaseAuthGateway', () => {
  it('fica pronto com o primeiro estado do Auth e expõe o usuário da sessão', async () => {
    const { gateway, emit } = setup();
    const ready = gateway.whenReady();

    emit(fakeUser({ emailVerified: true }));

    expect(await ready).toEqual({
      uid: 'ana',
      email: 'ana@example.com',
      emailVerified: true,
      signInProvider: 'password',
      phoneNumber: null,
    });
    expect(gateway.user()?.uid).toBe('ana');
  });

  it('identifica conta do Google para reautenticar pelo provedor certo', async () => {
    const { gateway, emit } = setup();
    emit(fakeUser({ providerData: [{ providerId: 'google.com' }] as User['providerData'] }));

    expect((await gateway.whenReady())?.signInProvider).toBe('google.com');
  });

  it('cadastra, envia a verificação de e-mail e devolve o uid', async () => {
    const { gateway, sdk } = setup();

    const uid = await gateway.signUp('ana@example.com', 'segredo1');

    expect(uid).toBe('ana');
    expect(sdk.createUserWithEmailAndPassword).toHaveBeenCalledWith(
      expect.anything(),
      'ana@example.com',
      'segredo1',
    );
    expect(sdk.sendEmailVerification).toHaveBeenCalled();
  });

  it('reautentica conta de senha com a credencial de e-mail e senha', async () => {
    const user = fakeUser();
    const { gateway, sdk, emit } = setup();
    emit(user);

    await gateway.reauthenticate('segredo1');

    expect(sdk.emailCredential).toHaveBeenCalledWith('ana@example.com', 'segredo1');
    expect(sdk.reauthenticateWithCredential).toHaveBeenCalledWith(user, {
      email: 'ana@example.com',
      password: 'segredo1',
    });
    expect(sdk.reauthenticateWithPopup).not.toHaveBeenCalled();
  });

  it('reautentica conta do Google com popup', async () => {
    const user = fakeUser({ providerData: [{ providerId: 'google.com' }] as User['providerData'] });
    const { gateway, sdk, emit } = setup();
    emit(user);

    await gateway.reauthenticate();

    expect(sdk.reauthenticateWithPopup).toHaveBeenCalledWith(user, { providerId: 'google.com' });
  });

  it('recarrega o usuário e força token novo para refletir a verificação do e-mail', async () => {
    const reload = vi.fn(() => Promise.resolve());
    const getIdToken = vi.fn<(forceRefresh?: boolean) => Promise<string>>(() =>
      Promise.resolve('id-token'),
    );
    const user = fakeUser({ reload, getIdToken });
    const { gateway, emit } = setup();
    emit(user);
    Object.assign(user, { emailVerified: true });

    await gateway.reloadUser();

    expect(reload).toHaveBeenCalled();
    expect(getIdToken).toHaveBeenCalledWith(true);
    expect(gateway.user()?.emailVerified).toBe(true);
  });

  it('falha ao pedir token sem sessão', async () => {
    const { gateway } = setup();

    await expect(gateway.idToken()).rejects.toThrow();
  });

  it('expõe o telefone vinculado ao login', async () => {
    const { gateway, emit } = setup();
    emit(fakeUser({ phoneNumber: '+5511999990000' }));

    expect((await gateway.whenReady())?.phoneNumber).toBe('+5511999990000');
  });

  it('vincula o celular: envia o SMS com reCAPTCHA e confirma o código', async () => {
    const getIdToken = vi.fn<(forceRefresh?: boolean) => Promise<string>>(() =>
      Promise.resolve('id-token'),
    );
    const user = fakeUser({ getIdToken });
    const { gateway, sdk, emit, confirmation, recaptcha } = setup();
    emit(user);
    const container = document.createElement('div');

    await gateway.sendPhoneCode('+5511999990000', container);
    Object.assign(user, { phoneNumber: '+5511999990000' });
    await gateway.confirmPhoneCode('123456');

    expect(sdk.recaptchaVerifier).toHaveBeenCalledWith(expect.anything(), container);
    expect(sdk.linkWithPhoneNumber).toHaveBeenCalledWith(user, '+5511999990000', recaptcha);
    expect(confirmation.confirm).toHaveBeenCalledWith('123456');
    expect(getIdToken).toHaveBeenCalledWith(true);
    expect(gateway.user()?.phoneNumber).toBe('+5511999990000');
  });

  it('limpa o reCAPTCHA quando o envio do SMS falha', async () => {
    const { gateway, sdk, emit, recaptcha } = setup();
    emit(fakeUser());
    vi.mocked(sdk.linkWithPhoneNumber).mockRejectedValueOnce(new Error('falhou'));

    await expect(
      gateway.sendPhoneCode('+5511999990000', document.createElement('div')),
    ).rejects.toThrow();
    expect(recaptcha.clear).toHaveBeenCalled();
  });

  it('recusa confirmar código sem SMS enviado', async () => {
    const { gateway, emit } = setup();
    emit(fakeUser());

    await expect(gateway.confirmPhoneCode('123456')).rejects.toThrow();
  });

  it('lê o papel da equipe do claim javiChatRole (#136)', async () => {
    const { gateway, emit } = setup();
    const getIdTokenResult = vi.fn(() => Promise.resolve({ claims: { javiChatRole: 'admin' } }));
    emit(fakeUser({ getIdTokenResult } as unknown as Partial<User>));

    expect(await gateway.staffRole()).toBe('admin');
  });

  it('claim ausente ou desconhecido não é papel da equipe (#136)', async () => {
    for (const claims of [{}, { javiChatRole: 'owner' }, { javiChatRole: 1 }]) {
      const { gateway, emit } = setup();
      emit(
        fakeUser({
          getIdTokenResult: vi.fn(() => Promise.resolve({ claims })),
        } as unknown as Partial<User>),
      );

      expect(await gateway.staffRole()).toBeNull();
    }
  });

  it('sem sessão não há papel (#136)', async () => {
    const { gateway } = setup();

    expect(await gateway.staffRole()).toBeNull();
  });
});
