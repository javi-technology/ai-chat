import { PROVEDORES_QUE_CANCELAM, preferenciaDeProvedor } from './provedor';

describe('preferenciaDeProvedor', () => {
  it.each(['avancado', 'premium'] as const)(
    'na faixa %s prefere provedores que cancelam a geração no abort',
    (faixa) => {
      expect(preferenciaDeProvedor(faixa)).toEqual({
        order: [...PROVEDORES_QUE_CANCELAM],
        allow_fallbacks: true,
      });
    },
  );

  it('mantém o fallback ligado: sem provedor que cancele, a regra continua "cobra o real"', () => {
    expect(preferenciaDeProvedor('premium')?.allow_fallbacks).toBe(true);
  });

  it.each(['basico', 'padrao'] as const)('na faixa %s não impõe ordem de provedor', (faixa) => {
    expect(preferenciaDeProvedor(faixa)).toBeUndefined();
  });

  it('lista os provedores que a doc de streaming da OpenRouter diz que cancelam', () => {
    expect(PROVEDORES_QUE_CANCELAM).toEqual([
      'openai',
      'anthropic',
      'deepinfra',
      'deepseek',
      'xai',
      'together',
    ]);
    for (const naoCancela of [
      'google-vertex',
      'google-ai-studio',
      'amazon-bedrock',
      'groq',
      'mistral',
    ]) {
      expect(PROVEDORES_QUE_CANCELAM).not.toContain(naoCancela);
    }
  });
});
