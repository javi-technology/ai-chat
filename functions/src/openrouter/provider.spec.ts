import { CANCELLING_PROVIDERS, providerPreference } from './provider';

describe('providerPreference', () => {
  it.each(['advanced', 'premium'] as const)(
    'na faixa %s prefere provedores que cancelam a geração no abort',
    (tier) => {
      expect(providerPreference(tier)).toEqual({
        order: [...CANCELLING_PROVIDERS],
        allow_fallbacks: true,
      });
    },
  );

  it('mantém o fallback ligado: sem provedor que cancele, a regra continua "cobra o real"', () => {
    expect(providerPreference('premium')?.allow_fallbacks).toBe(true);
  });

  it.each(['basic', 'standard'] as const)('na faixa %s não impõe ordem de provedor', (tier) => {
    expect(providerPreference(tier)).toBeUndefined();
  });

  it('lista os provedores que a doc de streaming da OpenRouter diz que cancelam', () => {
    expect(CANCELLING_PROVIDERS).toEqual([
      'openai',
      'anthropic',
      'deepinfra',
      'deepseek',
      'xai',
      'together',
    ]);
    for (const nonCancelling of [
      'google-vertex',
      'google-ai-studio',
      'amazon-bedrock',
      'groq',
      'mistral',
    ]) {
      expect(CANCELLING_PROVIDERS).not.toContain(nonCancelling);
    }
  });
});
