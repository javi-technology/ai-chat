import {
  catalogResponseSchema,
  servicePausedErrorSchema,
  servicePauseSchema,
  streamEventSchema,
} from './index';

const RESUMES_AT = '2031-03-11T03:00:00.000Z';

describe('pausa do serviço pelo limite diário (#132)', () => {
  it.each(['free', 'all'])('aceita o alcance %s com a hora da volta', (scope) => {
    expect(servicePauseSchema.parse({ scope, resumesAt: RESUMES_AT })).toEqual({
      scope,
      resumesAt: RESUMES_AT,
    });
  });

  it('marca a conta Free que segue com o saldo pago', () => {
    const pause = { scope: 'free', paidBalance: true, resumesAt: RESUMES_AT };
    expect(servicePauseSchema.parse(pause)).toEqual(pause);
    expect(servicePauseSchema.safeParse({ ...pause, paidBalance: 'sim' }).success).toBe(false);
  });

  it('o start leva a pausa quando a mensagem sai só do saldo pago', () => {
    const start = {
      type: 'start',
      conversationId: 'c1',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
    };
    const pause = { scope: 'free', paidBalance: true, resumesAt: RESUMES_AT };
    expect(streamEventSchema.parse(start)).toEqual(start);
    expect(streamEventSchema.parse({ ...start, pause })).toEqual({ ...start, pause });
  });

  it('recusa alcance desconhecido e hora inválida', () => {
    expect(servicePauseSchema.safeParse({ scope: 'images', resumesAt: RESUMES_AT }).success).toBe(
      false,
    );
    expect(servicePauseSchema.safeParse({ scope: 'all', resumesAt: 'amanhã' }).success).toBe(false);
  });

  it('o erro 429 leva o alcance, a volta e a espera', () => {
    const body = {
      code: 'SERVICE_PAUSED',
      message: 'm',
      scope: 'all',
      resumesAt: RESUMES_AT,
      retryAfterSeconds: 60,
    };
    expect(servicePausedErrorSchema.parse(body)).toEqual(body);
    expect(servicePausedErrorSchema.safeParse({ ...body, code: 'X' }).success).toBe(false);
  });

  it('catálogo sem o campo (API anterior) conta como sem pausa', () => {
    const catalog = catalogResponseSchema.parse({
      planId: 'free',
      freeModels: null,
      models: [],
      balance: { availableMicropoints: 0, nextExpiration: null },
      imageGeneration: null,
    });
    expect(catalog.pause).toBeNull();
  });
});
