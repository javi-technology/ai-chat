import { isServedBy } from './served-model';

describe('isServedBy (#131)', () => {
  it.each([
    ['openai/gpt-4.1-nano', 'openai/gpt-4.1-nano'],
    ['openai/gpt-4.1-nano-2025-04-14', 'openai/gpt-4.1-nano'],
    ['anthropic/claude-haiku-5.5-20261007', 'anthropic/claude-haiku-5.5'],
  ])('reconhece %s como %s, com ou sem a data da versão', (served, openrouterId) => {
    expect(isServedBy(served, openrouterId)).toBe(true);
  });

  it.each([
    ['openai/gpt-4.1-nano', 'openai/gpt-4.1'],
    ['openai/gpt-4.1-nano-2025-04-14', 'openai/gpt-4.1'],
    ['google/gemini-3.1-flash-lite-image-20260630', 'google/gemini-3.1-flash-lite'],
    ['anthropic/claude-opus-5.5-20260921', 'anthropic/claude-haiku-5.5'],
    ['served/model', 'vendor/basic-model'],
  ])('não confunde %s com %s', (served, openrouterId) => {
    expect(isServedBy(served, openrouterId)).toBe(false);
  });
});
