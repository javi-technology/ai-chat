import {
  apiErrorSchema,
  insufficientBalanceErrorSchema,
  messageAlreadySentErrorSchema,
  rateLimitedErrorSchema,
} from './errors';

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

describe('rateLimitedErrorSchema', () => {
  it('aceita o 429 com o tempo de espera em segundos', () => {
    const body = { code: 'RATE_LIMITED', message: 'Muitas requisições.', retryAfterSeconds: 30 };
    expect(rateLimitedErrorSchema.parse(body)).toEqual(body);
  });

  it('rejeita espera não inteira', () => {
    expect(
      rateLimitedErrorSchema.safeParse({
        code: 'RATE_LIMITED',
        message: 'x',
        retryAfterSeconds: 1.5,
      }).success,
    ).toBe(false);
  });
});

describe('messageAlreadySentErrorSchema (#123)', () => {
  it('aceita o 409 com a conversa onde a mensagem já está', () => {
    const body = {
      code: 'MESSAGE_ALREADY_SENT',
      message: 'Esta mensagem já tinha sido enviada.',
      conversationId: 'c1',
    };
    expect(messageAlreadySentErrorSchema.parse(body)).toEqual(body);
  });

  it('rejeita o erro sem a conversa', () => {
    expect(
      messageAlreadySentErrorSchema.safeParse({ code: 'MESSAGE_ALREADY_SENT', message: 'x' })
        .success,
    ).toBe(false);
  });
});
