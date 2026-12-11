import { HttpError } from '../errors';
import { classificationMessages, classificationTokens } from './classifier';
import {
  SAFETY_CONTEXT_LIMIT_TOKENS,
  checkInputUnitLimit,
  checkOutputUnitLimit,
  safetyContextTokens,
} from './context-limit';

/** Conversa de um turno cujo payload de entrada tem exatamente `tokens` tokens estimados. */
function turnsWithInputTokens(tokens: number) {
  const base = classificationTokens(
    classificationMessages('input', [{ role: 'user', content: '' }]),
  );
  // 3 caracteres por token na estimativa.
  return [{ role: 'user' as const, content: 'a'.repeat((tokens - base) * 3) }];
}

describe('limite de 32.000 tokens (decisão do dono)', () => {
  it('é 32.000', () => {
    expect(SAFETY_CONTEXT_LIMIT_TOKENS).toBe(32_000);
  });

  it('entrada: payload + max_tokens do plano no limite passa; um token a mais recusa', () => {
    const maxTokens = 1000;
    expect(() => {
      checkInputUnitLimit(turnsWithInputTokens(31_000), maxTokens);
    }).not.toThrow();
    const caught = (() => {
      try {
        checkInputUnitLimit(turnsWithInputTokens(31_001), maxTokens);
      } catch (error) {
        return error;
      }
      return null;
    })();
    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).code).toBe('CONTEXT_TOO_LONG');
  });

  it('saída: payload com a resposta inteira no limite passa; acima recusa', () => {
    const turns = [{ role: 'user' as const, content: 'Olá' }];
    const base = classificationTokens(classificationMessages('output', turns, ''));
    const fits = 'b'.repeat((SAFETY_CONTEXT_LIMIT_TOKENS - base) * 3);
    expect(() => {
      checkOutputUnitLimit(turns, fits);
    }).not.toThrow();
    expect(() => {
      checkOutputUnitLimit(turns, `${fits}bbb`);
    }).toThrow(HttpError);
  });

  it('contexto efetivo mostrado no catálogo desconta política e max_tokens', () => {
    const policy = classificationTokens(classificationMessages('input', []));
    expect(safetyContextTokens(8192)).toBe(32_000 - policy - 8192);
  });
});
