import { PLAN_DEFINITIONS, createProfileRequestSchema, userProfileSchema } from './account';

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

describe('PLAN_DEFINITIONS (#91)', () => {
  it('Free: 30 pontos por dia, sem acúmulo', () => {
    expect(PLAN_DEFINITIONS.free).toEqual({
      label: 'Free',
      priceBrlCents: 0,
      allowancePoints: 30,
      allowancePeriod: 'day',
      accumulation: null,
    });
  });

  it('Plus: 5.000 pontos por mês, R$ 20, validade de 3 meses e teto de 2×', () => {
    expect(PLAN_DEFINITIONS.plus).toEqual({
      label: 'Plus',
      priceBrlCents: 2000,
      allowancePoints: 5000,
      allowancePeriod: 'month',
      accumulation: { validityMonths: 3, capMultiplier: 2 },
    });
  });

  it('Pro: 16.000 pontos por mês, R$ 80, validade de 3 meses e teto de 2×', () => {
    expect(PLAN_DEFINITIONS.pro).toEqual({
      label: 'Pro',
      priceBrlCents: 8000,
      allowancePoints: 16_000,
      allowancePeriod: 'month',
      accumulation: { validityMonths: 3, capMultiplier: 2 },
    });
  });
});
