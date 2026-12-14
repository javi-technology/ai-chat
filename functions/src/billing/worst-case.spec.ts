import { IMAGE_TOKENS_ESTIMATE } from '@ai-chat/shared';
import { imageDescriptionWorstCaseNanoUsd, worstCaseNanoUsd, type ModelPrice } from './worst-case';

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

describe('imageDescriptionWorstCaseNanoUsd (#85)', () => {
  const vision: ModelPrice = { ...basic, imageNanoUsdPerImage: 1_000_000 };

  it('cobra a instrução, o teto de tokens da imagem, o max_tokens da descrição e o preço da imagem', () => {
    // (100 + 3.000) × 0,02 + 300 × 0,05 (US$/M) = 62.000 + 15.000 nUSD, mais US$ 0,001 da imagem
    expect(IMAGE_TOKENS_ESTIMATE).toBe(3000);
    expect(
      imageDescriptionWorstCaseNanoUsd({ model: vision, promptTokens: 100, maxTokens: 300 }),
    ).toBe(62_000 + 15_000 + 1_000_000);
  });

  it('segue o pior caso do modelo de visão: preço inválido lança em vez de virar zero', () => {
    const withoutPrice = { ...vision, promptNanoUsdPerMTokens: Number.NaN };
    expect(() =>
      imageDescriptionWorstCaseNanoUsd({ model: withoutPrice, promptTokens: 1, maxTokens: 1 }),
    ).toThrow(RangeError);
  });
});
