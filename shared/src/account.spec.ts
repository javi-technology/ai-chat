import { createProfileRequestSchema, userProfileSchema } from './account';

describe('createProfileRequestSchema', () => {
  it('aceita o cadastro com o aceite dos termos e da política', () => {
    expect(createProfileRequestSchema.parse({ termsAccepted: true })).toEqual({
      termsAccepted: true,
    });
  });

  it('rejeita o cadastro sem o aceite', () => {
    expect(createProfileRequestSchema.safeParse({ termsAccepted: false }).success).toBe(false);
    expect(createProfileRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('userProfileSchema', () => {
  it('aceita o perfil com as versões aceitas e a data do aceite', () => {
    const profile = {
      termsVersion: '2026-12-01',
      privacyVersion: '2026-12-01',
      termsAcceptedAt: '2026-12-03T12:00:00.000Z',
      planId: 'free',
    };
    expect(userProfileSchema.parse(profile)).toEqual(profile);
  });

  it('rejeita data do aceite fora do formato ISO', () => {
    expect(
      userProfileSchema.safeParse({
        termsVersion: 'v1',
        privacyVersion: 'v1',
        termsAcceptedAt: 'ontem',
        planId: 'free',
      }).success,
    ).toBe(false);
  });
});

describe('userProfileSchema.planId', () => {
  it('rejeita plano desconhecido', () => {
    expect(
      userProfileSchema.safeParse({
        termsVersion: 'v1',
        privacyVersion: 'v1',
        termsAcceptedAt: '2026-12-03T12:00:00.000Z',
        planId: 'diamante',
      }).success,
    ).toBe(false);
  });
});
