import { TestBed } from '@angular/core/testing';
import {
  Router,
  UrlTree,
  provideRouter,
  type ActivatedRouteSnapshot,
  type RouterStateSnapshot,
} from '@angular/router';
import type { Auth, User } from 'firebase/auth';
import { AuthGateway } from '../auth/auth-gateway';
import { FirebaseAuthGateway, type FirebaseAuthSdk } from '../auth/firebase-auth-gateway';
import { FakeAuthGateway, VERIFIED_USER } from '../../../testing/fake-auth-gateway';
import { adminGuard, guestGuard, signedInGuard, verifiedGuard } from './guards';

function setup(user: typeof VERIFIED_USER | null, role: 'admin' | 'support' | null = null) {
  const auth = new FakeAuthGateway();
  auth.state.set(user);
  auth.staffRole.mockResolvedValue(role);
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AuthGateway, useValue: auth }],
  });
  const router = TestBed.inject(Router);
  const run = (guard: typeof signedInGuard) =>
    TestBed.runInInjectionContext(() =>
      guard({} as unknown as ActivatedRouteSnapshot, {} as unknown as RouterStateSnapshot),
    ) as Promise<boolean | UrlTree>;
  const url = (result: boolean | UrlTree) =>
    result instanceof UrlTree ? router.serializeUrl(result) : result;
  return { run, url };
}

describe('verifiedGuard', () => {
  it('manda para o login sem sessão', async () => {
    const { run, url } = setup(null);

    expect(url(await run(verifiedGuard))).toBe('/login');
  });

  it('nega acesso sem e-mail verificado e manda para a verificação', async () => {
    const { run, url } = setup({ ...VERIFIED_USER, emailVerified: false });

    expect(url(await run(verifiedGuard))).toBe('/verify-email');
  });

  it('libera com e-mail verificado', async () => {
    const { run, url } = setup(VERIFIED_USER);

    expect(url(await run(verifiedGuard))).toBe(true);
  });
});

describe('signedInGuard', () => {
  it('exige sessão', async () => {
    const { run, url } = setup(null);

    expect(url(await run(signedInGuard))).toBe('/login');
  });

  it('libera qualquer sessão, mesmo sem verificação', async () => {
    const { run, url } = setup({ ...VERIFIED_USER, emailVerified: false });

    expect(url(await run(signedInGuard))).toBe(true);
  });
});

describe('guestGuard', () => {
  it('libera quem não está logado', async () => {
    const { run, url } = setup(null);

    expect(url(await run(guestGuard))).toBe(true);
  });

  it('manda quem já entrou para o início', async () => {
    const { run, url } = setup(VERIFIED_USER);

    expect(url(await run(guestGuard))).toBe('/');
  });
});

describe('guardas depois de um boot sem sessão', () => {
  // Gateway real: o `whenReady()` resolve uma vez só, com o primeiro estado
  // do Auth (null no boot sem sessão); o login/cadastro chega depois.
  function bootWithoutSession() {
    let listener: ((user: User | null) => void) | undefined;
    const sdk = {
      onAuthStateChanged: (_auth: Auth, next: (user: User | null) => void) => {
        listener = next;
        return () => {};
      },
    } as unknown as FirebaseAuthSdk;
    const gateway = new FirebaseAuthGateway({} as Auth, sdk);
    listener?.(null);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthGateway, useValue: gateway }],
    });
    const router = TestBed.inject(Router);
    const run = (guard: typeof signedInGuard) =>
      TestBed.runInInjectionContext(() =>
        guard({} as unknown as ActivatedRouteSnapshot, {} as unknown as RouterStateSnapshot),
      ) as Promise<boolean | UrlTree>;
    const url = (result: boolean | UrlTree) =>
      result instanceof UrlTree ? router.serializeUrl(result) : result;
    const signIn = (emailVerified: boolean) =>
      listener?.({
        uid: 'ana',
        email: 'ana@example.com',
        emailVerified,
        phoneNumber: null,
        providerData: [{ providerId: 'password' }],
      } as unknown as User);
    return { run, url, signIn };
  }

  it('libera a verificação de e-mail logo depois do cadastro', async () => {
    const { run, url, signIn } = bootWithoutSession();
    expect(url(await run(signedInGuard))).toBe('/login');

    signIn(false);

    expect(url(await run(signedInGuard))).toBe(true);
  });

  it('tira do login e do cadastro quem acabou de entrar', async () => {
    const { run, url, signIn } = bootWithoutSession();
    expect(url(await run(guestGuard))).toBe(true);

    signIn(true);

    expect(url(await run(guestGuard))).toBe('/');
  });
});

describe('adminGuard (#136)', () => {
  it('manda para o login sem sessão', async () => {
    const { run, url } = setup(null);

    expect(url(await run(adminGuard))).toBe('/login');
  });

  it('exige e-mail verificado', async () => {
    const { run, url } = setup({ ...VERIFIED_USER, emailVerified: false }, 'admin');

    expect(url(await run(adminGuard))).toBe('/verify-email');
  });

  it.each([null, 'support'] as const)('manda o papel %s para o início', async (role) => {
    const { run, url } = setup(VERIFIED_USER, role);

    expect(url(await run(adminGuard))).toBe('/');
  });

  it('libera o admin', async () => {
    const { run, url } = setup(VERIFIED_USER, 'admin');

    expect(url(await run(adminGuard))).toBe(true);
  });

  it('falha ao ler o papel manda para o início', async () => {
    const { run, url } = setup(VERIFIED_USER, 'admin');
    const auth = TestBed.inject(AuthGateway) as unknown as FakeAuthGateway;
    auth.staffRole.mockRejectedValue(new Error('sem rede'));

    expect(url(await run(adminGuard))).toBe('/');
  });

  it('troca de conta enquanto lê o papel manda para o início', async () => {
    const { run, url } = setup(VERIFIED_USER, 'admin');
    const auth = TestBed.inject(AuthGateway) as unknown as FakeAuthGateway;
    auth.staffRole.mockImplementation(() => {
      auth.state.set({ ...VERIFIED_USER, uid: 'bia' });
      return Promise.resolve('admin');
    });

    expect(url(await run(adminGuard))).toBe('/');
  });
});
