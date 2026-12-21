import { imageGenerationNanoUsd, worstCaseNanoUsd, type ModelPrice } from './worst-case';

const basic: ModelPrice = {
  modelId: 'meta-llama/llama-3.1-8b-instruct',
  promptNanoUsdPerMTokens: 20_000_000, // US$ 0,02/M
  completionNanoUsdPerMTokens: 50_000_000, // US$ 0,05/M
};

const expensive: ModelPrice = {
  modelId: 'anthropic/claude-fable-5.2',
  promptNanoUsdPerMTokens: 8_000_000_000, // US$ 8/M
  completionNanoUsdPerMTokens: 40_000_000_000, // US$ 40/M
};

describe('worstCaseNanoUsd', () => {
  it('soma entrada estimada e max_tokens de saída pelo preço do modelo', () => {
    // 2.000 × 0,02 + 512 × 0,05 (US$/M) = 40.000 + 25.600 nUSD
    expect(worstCaseNanoUsd({ inputTokens: 2000, maxTokens: 512, models: [basic] })).toBe(65_600);
  });

  it('soma o preço por imagem do modelo (pricing.image) a cada imagem (#83)', () => {
    const vision: ModelPrice = { ...basic, imageNanoUsdPerImage: 1_000_000 };
    expect(
      worstCaseNanoUsd({ inputTokens: 2000, maxTokens: 512, images: 2, models: [vision] }),
    ).toBe(65_600 + 2_000_000);
  });

  it('sem imagens ou sem preço por imagem, o pior caso não muda', () => {
    const vision: ModelPrice = { ...basic, imageNanoUsdPerImage: 1_000_000 };
    expect(worstCaseNanoUsd({ inputTokens: 2000, maxTokens: 512, models: [vision] })).toBe(65_600);
    expect(
      worstCaseNanoUsd({ inputTokens: 2000, maxTokens: 512, images: 3, models: [basic] }),
    ).toBe(65_600);
  });

  it('recusa número de imagens que não é inteiro não negativo', () => {
    expect(() =>
      worstCaseNanoUsd({ inputTokens: 1, maxTokens: 1, images: -1, models: [basic] }),
    ).toThrow(RangeError);
  });

  it('usa o modelo mais caro da lista de fallback', () => {
    expect(worstCaseNanoUsd({ inputTokens: 21, maxTokens: 64, models: [basic, expensive] })).toBe(
      21 * 8_000 + 64 * 40_000,
    );
  });

  it('arredonda para cima a fração de nano-USD', () => {
    // 1 token × US$ 0,0015/M = 1,5 nUSD → 2
    const fractional = { ...basic, promptNanoUsdPerMTokens: 1_500_000 };
    expect(worstCaseNanoUsd({ inputTokens: 1, maxTokens: 0, models: [fractional] })).toBe(2);
  });

  it('aplica o preço do override quando a entrada passa do limiar do modelo', () => {
    const withOverride: ModelPrice = {
      ...basic,
      overrides: [
        {
          minPromptTokens: 200_000,
          promptNanoUsdPerMTokens: 40_000_000,
          completionNanoUsdPerMTokens: 100_000_000,
        },
      ],
    };
    expect(worstCaseNanoUsd({ inputTokens: 199_999, maxTokens: 0, models: [withOverride] })).toBe(
      Math.ceil((199_999 * 20_000_000) / 1e6),
    );
    expect(
      worstCaseNanoUsd({ inputTokens: 200_001, maxTokens: 1000, models: [withOverride] }),
    ).toBe(Math.ceil((200_001 * 40_000_000) / 1e6) + 100_000);
  });

  it('recusa lista de modelos vazia', () => {
    expect(() => worstCaseNanoUsd({ inputTokens: 1, maxTokens: 1, models: [] })).toThrow(
      RangeError,
    );
  });

  it('recusa preço ausente ou inválido em vez de tratá-lo como zero', () => {
    const withoutPrice = { ...basic, completionNanoUsdPerMTokens: Number.NaN };
    expect(() =>
      worstCaseNanoUsd({ inputTokens: 1, maxTokens: 1, models: [withoutPrice] }),
    ).toThrow(RangeError);
  });

  it.each([
    [-1, 1],
    [1, -1],
    [1.5, 1],
  ])('recusa tokens de entrada %s ou max_tokens %s inválidos', (inputTokens, maxTokens) => {
    expect(() => worstCaseNanoUsd({ inputTokens, maxTokens, models: [basic] })).toThrow(RangeError);
  });
});

describe('imageGenerationNanoUsd (#126)', () => {
  // google/gemini-3.1-flash-lite-image em 20/12/2026.
  const gemini = {
    promptNanoUsdPerMTokens: 250_000_000, // US$ 0,25/M
    completionNanoUsdPerMTokens: 1_500_000_000, // US$ 1,50/M
    imageOutputNanoUsdPerMTokens: 30_000_000_000, // US$ 30/M
  };

  it('reserva só o prompt atual e 2048 tokens de saída ao preço de imagem', () => {
    // 1.338 × 0,25 + 2.048 × 30 (US$/M) = 334.500 + 61.440.000 nUSD
    expect(imageGenerationNanoUsd({ promptTokens: 1338, model: gemini })).toBe(61_774_500);
  });

  it('usa o preço de saída de texto quando ele é o maior', () => {
    const odd = { ...gemini, completionNanoUsdPerMTokens: 40_000_000_000 };
    expect(imageGenerationNanoUsd({ promptTokens: 0, model: odd })).toBe(2048 * 40_000);
  });

  it('custo indicativo: 1.290 tokens de imagem e o prompt dado', () => {
    // 50 × 0,25 + 1.290 × 30 = 12.500 + 38.700.000 nUSD
    expect(imageGenerationNanoUsd({ promptTokens: 50, outputTokens: 1290, model: gemini })).toBe(
      38_712_500,
    );
  });

  it('arredonda para cima e recusa preço ou tokens inválidos', () => {
    expect(
      imageGenerationNanoUsd({
        promptTokens: 1,
        outputTokens: 0,
        model: { ...gemini, promptNanoUsdPerMTokens: 1 },
      }),
    ).toBe(1);
    expect(() =>
      imageGenerationNanoUsd({
        promptTokens: 1,
        model: { ...gemini, imageOutputNanoUsdPerMTokens: -1 },
      }),
    ).toThrow(RangeError);
    expect(() => imageGenerationNanoUsd({ promptTokens: 1.5, model: gemini })).toThrow(RangeError);
  });
});
