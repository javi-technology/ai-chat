import { healthResponseSchema } from './health';

describe('healthResponseSchema', () => {
  it('aceita a resposta de saúde com status ok', () => {
    expect(healthResponseSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
  });

  it('rejeita status diferente de ok', () => {
    expect(healthResponseSchema.safeParse({ status: 'error' }).success).toBe(false);
  });
});
