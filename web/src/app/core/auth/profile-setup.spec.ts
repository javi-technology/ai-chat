import { TestBed } from '@angular/core/testing';
import { AccountApi } from '../api/account-api';
import type { SessionUser } from './auth-gateway';
import { ProfileSetup } from './profile-setup';
import { TermsAcceptance } from './terms-acceptance';

const USER: SessionUser = {
  uid: 'ana',
  email: 'ana@example.com',
  emailVerified: true,
  signInProvider: 'password',
  phoneNumber: '+5511999990000',
};

const PROFILE = {
  termsVersion: 'v1',
  privacyVersion: 'v1',
  termsAcceptedAt: '2026-12-03T12:00:00.000Z',
  planId: 'free' as const,
};

function setup(profile: { planId: 'free' | 'plus' | 'pro' } | null, pending: boolean) {
  const api = {
    getProfile: vi.fn(() => Promise.resolve(profile)),
    createProfile: vi.fn(() => Promise.resolve(PROFILE)),
  };
  const terms = { isPending: vi.fn(() => pending), clear: vi.fn(), markPending: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: AccountApi, useValue: api },
      { provide: TermsAcceptance, useValue: terms },
    ],
  });
  return { setup: TestBed.inject(ProfileSetup), api, terms };
}

describe('ProfileSetup', () => {
  it('fica pronto quando o perfil já existe', async () => {
    const { setup: profileSetup, api } = setup(PROFILE, false);

    expect(await profileSetup.ensure(USER)).toBe('ready');
    expect(api.createProfile).not.toHaveBeenCalled();
  });

  it('cria o perfil com o aceite feito no cadastro e limpa a pendência', async () => {
    const { setup: profileSetup, api, terms } = setup(null, true);

    expect(await profileSetup.ensure(USER)).toBe('ready');
    expect(api.createProfile).toHaveBeenCalled();
    expect(terms.clear).toHaveBeenCalledWith('ana');
  });

  it('pede o aceite quando não há perfil nem aceite pendente (conta de outro app)', async () => {
    const { setup: profileSetup, api } = setup(null, false);

    expect(await profileSetup.ensure(USER)).toBe('needs-terms');
    expect(api.createProfile).not.toHaveBeenCalled();
  });

  it('pede o celular ao Free sem telefone vinculado', async () => {
    const { setup: profileSetup } = setup(PROFILE, false);

    expect(await profileSetup.ensure({ ...USER, phoneNumber: null })).toBe('needs-phone');
  });

  it('pede o celular também logo depois de criar o perfil Free', async () => {
    const { setup: profileSetup } = setup(null, true);

    expect(await profileSetup.ensure({ ...USER, phoneNumber: null })).toBe('needs-phone');
  });

  it('não pede celular ao plano pago', async () => {
    const { setup: profileSetup } = setup({ ...PROFILE, planId: 'plus' }, false);

    expect(await profileSetup.ensure({ ...USER, phoneNumber: null })).toBe('ready');
  });
});
