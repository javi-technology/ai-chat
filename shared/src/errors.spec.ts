import { apiErrorSchema, insufficientBalanceErrorSchema } from './errors';

describe('apiErrorSchema', () => {
  it('aceita code e message', () => {
    expect(apiErrorSchema.parse({ code: 'X', message: 'Mensagem.' })).toEqual({
      code: 'X',
      message: 'Mensagem.',
    });
  });

  it('rejeita erro sem message', () => {
    expect(apiErrorSchema.safeParse({ code: 'X' }).success).toBe(false);
  });
});

describe('insufficientBalanceErrorSchema', () => {
  it('aceita o erro com os modelos alternativos e a disponibilidade de recarga', () => {
    const body = {
      code: 'INSUFFICIENT_BALANCE',
      message: 'Saldo insuficiente.',
      alternativeModels: ['meta-llama/llama-3.1-8b-instruct'],
      topupAvailable: false,
    };
    expect(insufficientBalanceErrorSchema.parse(body)).toEqual(body);
  });

  it('rejeita outro code', () => {
    expect(
      insufficientBalanceErrorSchema.safeParse({
        code: 'OTHER',
        message: 'x',
        alternativeModels: [],
        topupAvailable: false,
      }).success,
    ).toBe(false);
  });
});
