import { TestBed } from '@angular/core/testing';
import {
  Router,
  UrlTree,
  provideRouter,
  type ActivatedRouteSnapshot,
  type RouterStateSnapshot,
} from '@angular/router';
import { AuthGateway } from '../auth/auth-gateway';
import { FakeAuthGateway, VERIFIED_USER } from '../../../testing/fake-auth-gateway';
import { guestGuard, signedInGuard, verifiedGuard } from './guards';

function setup(user: typeof VERIFIED_USER | null) {
  const auth = new FakeAuthGateway();
  auth.state.set(user);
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
