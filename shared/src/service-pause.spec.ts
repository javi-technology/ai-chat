import { catalogResponseSchema, servicePausedErrorSchema, servicePauseSchema } from './index';

const RESUMES_AT = '2031-03-11T03:00:00.000Z';

describe('pausa do serviço pelo limite diário (#132)', () => {
  it.each(['free', 'all'])('aceita o alcance %s com a hora da volta', (scope) => {
    expect(servicePauseSchema.parse({ scope, resumesAt: RESUMES_AT })).toEqual({
      scope,
      resumesAt: RESUMES_AT,
    });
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
