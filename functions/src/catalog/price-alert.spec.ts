import type { OpenRouterModel } from '../openrouter/models';
import { comparePrices } from './price-alert';

function model(overrides: Partial<OpenRouterModel> = {}): OpenRouterModel {
  return {
    openrouterId: 'x/a',
    contextTokens: 1000,
    promptNanoUsdPerMTokens: 100,
    completionNanoUsdPerMTokens: 400,
    inputModalities: ['text'],
    ...overrides,
  };
}

const INVALID = [-100, NaN, Infinity, -Infinity, 100.5, Number.MAX_SAFE_INTEGER + 1];

describe('comparePrices (#134)', () => {
  it.each([...INVALID, '100'])('preço anterior inválido (%s): sem percentual', (previous) => {
    const data = { promptNanoUsdPerMTokens: previous, completionNanoUsdPerMTokens: 100 };

    expect(comparePrices(data, model(), 20)).toEqual({
      // O outro preço do modelo segue comparado.
      changes: [
        {
          field: 'completionNanoUsdPerMTokens',
          previousNanoUsd: 100,
          nextNanoUsd: 400,
          changePercent: 300,
        },
      ],
      invalid: [{ field: 'promptNanoUsdPerMTokens', side: 'previous' }],
    });
  });

  it.each(INVALID)('preço novo inválido (%s): sem percentual', (next) => {
    const data = { promptNanoUsdPerMTokens: 100, completionNanoUsdPerMTokens: 400 };

    expect(comparePrices(data, model({ promptNanoUsdPerMTokens: next }), 20)).toEqual({
      changes: [],
      invalid: [{ field: 'promptNanoUsdPerMTokens', side: 'next' }],
    });
  });

  it.each([undefined, null])('preço anterior ausente (%s) não é inválido', (previous) => {
    const data = { promptNanoUsdPerMTokens: previous, completionNanoUsdPerMTokens: 400 };

    expect(comparePrices(data, model(), 20)).toEqual({ changes: [], invalid: [] });
  });
});
