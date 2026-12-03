import { piorCasoNanoUsd, type PrecoModelo } from './pior-caso';

const basico: PrecoModelo = {
  modelId: 'meta-llama/llama-3.1-8b-instruct',
  promptNanoUsdPerMTokens: 20_000_000, // US$ 0,02/M
  completionNanoUsdPerMTokens: 50_000_000, // US$ 0,05/M
};

const caro: PrecoModelo = {
  modelId: 'anthropic/claude-fable-5.2',
  promptNanoUsdPerMTokens: 8_000_000_000, // US$ 8/M
  completionNanoUsdPerMTokens: 40_000_000_000, // US$ 40/M
};

describe('piorCasoNanoUsd', () => {
  it('soma entrada estimada e max_tokens de saída pelo preço do modelo', () => {
    // 2.000 × 0,02 + 512 × 0,05 (US$/M) = 40.000 + 25.600 nUSD
    expect(piorCasoNanoUsd({ tokensEntrada: 2000, maxTokens: 512, modelos: [basico] })).toBe(
      65_600,
    );
  });

  it('usa o modelo mais caro da lista de fallback', () => {
    expect(piorCasoNanoUsd({ tokensEntrada: 21, maxTokens: 64, modelos: [basico, caro] })).toBe(
      21 * 8_000 + 64 * 40_000,
    );
  });

  it('arredonda para cima a fração de nano-USD', () => {
    // 1 token × US$ 0,0015/M = 1,5 nUSD → 2
    const fracionado = { ...basico, promptNanoUsdPerMTokens: 1_500_000 };
    expect(piorCasoNanoUsd({ tokensEntrada: 1, maxTokens: 0, modelos: [fracionado] })).toBe(2);
  });

  it('aplica o preço do override quando a entrada passa do limiar do modelo', () => {
    const comOverride: PrecoModelo = {
      ...basico,
      overrides: [
        {
          minPromptTokens: 200_000,
          promptNanoUsdPerMTokens: 40_000_000,
          completionNanoUsdPerMTokens: 100_000_000,
        },
      ],
    };
    expect(piorCasoNanoUsd({ tokensEntrada: 199_999, maxTokens: 0, modelos: [comOverride] })).toBe(
      Math.ceil((199_999 * 20_000_000) / 1e6),
    );
    expect(
      piorCasoNanoUsd({ tokensEntrada: 200_001, maxTokens: 1000, modelos: [comOverride] }),
    ).toBe(Math.ceil((200_001 * 40_000_000) / 1e6) + 100_000);
  });

  it('recusa lista de modelos vazia', () => {
    expect(() => piorCasoNanoUsd({ tokensEntrada: 1, maxTokens: 1, modelos: [] })).toThrow(
      RangeError,
    );
  });

  it('recusa preço ausente ou inválido em vez de tratá-lo como zero', () => {
    const semPreco = { ...basico, completionNanoUsdPerMTokens: Number.NaN };
    expect(() => piorCasoNanoUsd({ tokensEntrada: 1, maxTokens: 1, modelos: [semPreco] })).toThrow(
      RangeError,
    );
  });

  it.each([
    [-1, 1],
    [1, -1],
    [1.5, 1],
  ])('recusa tokens de entrada %s ou max_tokens %s inválidos', (tokensEntrada, maxTokens) => {
    expect(() => piorCasoNanoUsd({ tokensEntrada, maxTokens, modelos: [basico] })).toThrow(
      RangeError,
    );
  });
});
