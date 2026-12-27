import { describe, expect, it } from 'vitest';
import { detectImageIntent } from './image-intent';
import { IMAGE_INTENT_CASES } from './image-intent-probes';
import { MAX_IMAGE_PROMPT_CHARS } from './image-generation';

describe('detectImageIntent (#152)', () => {
  // As tabelas ficam em `image-intent-probes.ts`, que a web e a API também
  // usam para conferir que enviar sem clicar na sugestão nunca gera imagem.
  describe.each(Object.entries(IMAGE_INTENT_CASES))('%s', (_group, cases) => {
    it.each(cases)('"%s" → %s', (prompt, expected) => {
      expect(detectImageIntent(prompt)).toBe(expected);
    });
  });

  it('descrição maior que o limite da geração não é intenção clara', () => {
    const prompt = `Gere uma imagem de ${'um gato '.repeat(MAX_IMAGE_PROMPT_CHARS)}`;
    expect(detectImageIntent(prompt)).toBe('none');
  });

  it('bloco de código não é pedido de imagem', () => {
    expect(detectImageIntent('Gere uma imagem com este código:\n```js\ndraw()\n```')).toBe('none');
  });
});
