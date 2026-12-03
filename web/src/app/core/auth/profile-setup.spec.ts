import { TestBed } from '@angular/core/testing';
import { AccountApi } from '../api/account-api';
import { ProfileSetup } from './profile-setup';
import { TermsAcceptance } from './terms-acceptance';

const PROFILE = {
  termsVersion: 'v1',
  privacyVersion: 'v1',
  termsAcceptedAt: '2026-12-03T12:00:00.000Z',
  planId: 'free' as const,
};

function setup(profile: typeof PROFILE | null, pending: boolean) {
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

    expect(await profileSetup.ensure('ana')).toBe('ready');
    expect(api.createProfile).not.toHaveBeenCalled();
  });

  it('cria o perfil com o aceite feito no cadastro e limpa a pendência', async () => {
    const { setup: profileSetup, api, terms } = setup(null, true);

    expect(await profileSetup.ensure('ana')).toBe('ready');
    expect(api.createProfile).toHaveBeenCalled();
    expect(terms.clear).toHaveBeenCalledWith('ana');
  });

  it('pede o aceite quando não há perfil nem aceite pendente (conta de outro app)', async () => {
    const { setup: profileSetup, api } = setup(null, false);

    expect(await profileSetup.ensure('ana')).toBe('needs-terms');
    expect(api.createProfile).not.toHaveBeenCalled();
  });
});
