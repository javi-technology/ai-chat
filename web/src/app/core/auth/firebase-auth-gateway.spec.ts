import type { Auth, User } from 'firebase/auth';
import { FirebaseAuthGateway, type FirebaseAuthSdk } from './firebase-auth-gateway';

function fakeUser(overrides: Partial<User> = {}): User {
  return {
    uid: 'ana',
    email: 'ana@example.com',
    emailVerified: false,
    providerData: [{ providerId: 'password' }],
    reload: vi.fn(() => Promise.resolve()),
    getIdToken: vi.fn(() => Promise.resolve('id-token')),
    ...overrides,
  } as unknown as User;
}

function setup(user: User | null = null) {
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
    sendPasswordResetEmail: vi.fn(() => Promise.resolve()),
    reauthenticateWithCredential: vi.fn(() => Promise.resolve()),
    reauthenticateWithPopup: vi.fn(() => Promise.resolve()),
    emailCredential: vi.fn((email: string, password: string) => ({ email, password })),
    googleProvider: vi.fn(() => ({ providerId: 'google.com' })),
  } as unknown as FirebaseAuthSdk;
  const gateway = new FirebaseAuthGateway(auth, sdk);
  return {
    gateway,
    sdk,
    auth,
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
});
