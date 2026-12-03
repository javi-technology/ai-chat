import { respostaSaudeSchema } from './saude';

describe('respostaSaudeSchema', () => {
  it('aceita a resposta de saúde com status ok', () => {
    expect(respostaSaudeSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
  });

  it('rejeita status diferente de ok', () => {
    expect(respostaSaudeSchema.safeParse({ status: 'erro' }).success).toBe(false);
  });
});
