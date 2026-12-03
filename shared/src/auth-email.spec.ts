import { normalizeEmail, passwordResetRequestSchema } from './auth-email';

describe('passwordResetRequestSchema', () => {
  it('aceita e normaliza o e-mail (espaços e maiúsculas)', () => {
    expect(passwordResetRequestSchema.parse({ email: ' Ana@Example.COM ' })).toEqual({
      email: 'ana@example.com',
    });
  });

  it('rejeita e-mail inválido ou ausente', () => {
    expect(passwordResetRequestSchema.safeParse({ email: 'ana' }).success).toBe(false);
    expect(passwordResetRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('normalizeEmail', () => {
  it('tira espaços e passa para minúsculas', () => {
    expect(normalizeEmail('  Bia@Example.com')).toBe('bia@example.com');
  });
});
