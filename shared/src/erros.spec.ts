import { erroApiSchema, erroSaldoInsuficienteSchema } from './erros';

describe('erroApiSchema', () => {
  it('aceita code e message', () => {
    expect(erroApiSchema.parse({ code: 'X', message: 'Mensagem.' })).toEqual({
      code: 'X',
      message: 'Mensagem.',
    });
  });

  it('rejeita erro sem message', () => {
    expect(erroApiSchema.safeParse({ code: 'X' }).success).toBe(false);
  });
});

describe('erroSaldoInsuficienteSchema', () => {
  it('aceita o erro com os modelos alternativos e a disponibilidade de recarga', () => {
    const corpo = {
      code: 'SALDO_INSUFICIENTE',
      message: 'Saldo insuficiente.',
      alternativeModels: ['meta-llama/llama-3.1-8b-instruct'],
      topupAvailable: false,
    };
    expect(erroSaldoInsuficienteSchema.parse(corpo)).toEqual(corpo);
  });

  it('rejeita outro code', () => {
    expect(
      erroSaldoInsuficienteSchema.safeParse({
        code: 'OUTRO',
        message: 'x',
        alternativeModels: [],
        topupAvailable: false,
      }).success,
    ).toBe(false);
  });
});
