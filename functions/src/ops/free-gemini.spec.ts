import { FREE_GEMINI_MODEL_ID, freeGeminiUpdate } from './free-gemini';

/** `models/gemini-3-1-flash-lite` como está em produção (#92). */
function target(overrides: Record<string, unknown> = {}) {
  return {
    openrouterId: 'google/gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash Lite',
    tier: 'standard',
    contextTokens: 1_048_576,
    promptNanoUsdPerMTokens: 250_000_000,
    completionNanoUsdPerMTokens: 1_500_000_000,
    inputModalities: ['text', 'image', 'video', 'file', 'audio'],
    imageNanoUsdPerImage: 250,
    ...overrides,
  };
}

function freePlan(gemini: string | null = 'gemini-2-5-flash-lite') {
  return {
    maxTokens: 1024,
    contextTokens: 4000,
    allowanceNanoUsd: 10_500_525,
    models: {
      claude: 'claude-haiku-5-5',
      gpt: 'gpt-4-1-nano',
      ...(gemini === null ? {} : { gemini }),
    },
  };
}

describe('freeGeminiUpdate (#125)', () => {
  it('aponta só models.gemini do plans/free para o Gemini 3.1 Flash Lite', () => {
    expect(FREE_GEMINI_MODEL_ID).toBe('gemini-3-1-flash-lite');
    expect(freeGeminiUpdate(freePlan(), target())).toEqual({
      path: 'plans/free',
      from: 'gemini-2-5-flash-lite',
      fields: { 'models.gemini': 'gemini-3-1-flash-lite' },
    });
  });

  it('plano sem Gemini: inclui a marca', () => {
    expect(freeGeminiUpdate(freePlan(null), target())).toMatchObject({
      from: null,
      fields: { 'models.gemini': 'gemini-3-1-flash-lite' },
    });
  });

  it('já trocado: nada a gravar (o script pode rodar de novo)', () => {
    expect(freeGeminiUpdate(freePlan('gemini-3-1-flash-lite'), target())).toBeNull();
  });

  it('recusa sem plans/free ou sem models no plano', () => {
    expect(() => freeGeminiUpdate(undefined, target())).toThrow('plans/free');
    expect(() => freeGeminiUpdate({ maxTokens: 1024 }, target())).toThrow('plans/free');
    expect(() => freeGeminiUpdate({ models: ['gemini-2-5-flash-lite'] }, target())).toThrow(
      'plans/free',
    );
  });

  it.each([
    ['ausente', undefined],
    ['com outro slug', target({ openrouterId: 'google/gemini-2.5-flash-lite' })],
    ['oculto', target({ hidden: true })],
    ['sem imagem', target({ inputModalities: ['text'] })],
  ])('recusa com o modelo de destino %s, sem gravar', (_caso, model) => {
    expect(() => freeGeminiUpdate(freePlan(), model)).toThrow('models/gemini-3-1-flash-lite');
  });
});
