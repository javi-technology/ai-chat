import express from 'express';
import request from 'supertest';
import { apiErrorSchema, insufficientBalanceErrorSchema } from '@ai-chat/shared';
import {
  HttpError,
  insufficientBalanceError,
  errorHandler,
  imageDescriptionFailedError,
  requestRefusedError,
  safetyDailyLimitError,
  safetyUnavailableError,
  tooManyRefusalsError,
} from './errors';

function appThatThrows(error: unknown) {
  const app = express();
  app.get('/fail', () => {
    throw error;
  });
  app.use(errorHandler);
  return app;
}

describe('insufficientBalanceError', () => {
  it('cria um HttpError 402 com code INSUFFICIENT_BALANCE e as alternativas', () => {
    const error = insufficientBalanceError({ alternativeModels: ['cheap'], topupAvailable: false });

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(402);
    expect(error.code).toBe('INSUFFICIENT_BALANCE');
  });
});

describe('errorHandler', () => {
  it('responde o HttpError de negócio com status, code, message e detalhes', async () => {
    const response = await request(
      appThatThrows(
        insufficientBalanceError({ alternativeModels: ['cheap'], topupAvailable: false }),
      ),
    ).get('/fail');

    expect(response.status).toBe(402);
    expect(insufficientBalanceErrorSchema.parse(response.body)).toEqual({
      code: 'INSUFFICIENT_BALANCE',
      message: 'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
      alternativeModels: ['cheap'],
      topupAvailable: false,
    });
  });

  it('não expõe a mensagem de um HttpError 5xx', async () => {
    const response = await request(
      appThatThrows(new HttpError(503, 'UNAVAILABLE', 'detalhe interno do provedor')),
    ).get('/fail');

    expect(response.status).toBe(503);
    expect(apiErrorSchema.parse(response.body)).toEqual({
      code: 'UNAVAILABLE',
      message: 'Serviço temporariamente indisponível. Tente novamente.',
    });
  });

  it('responde 500 genérico para erro inesperado, sem detalhe interno', async () => {
    const response = await request(appThatThrows(new Error('stack secreta'))).get('/fail');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Erro interno. Tente novamente.',
    });
  });
});

describe('erros da verificação de segurança (#57)', () => {
  it('recusa com 422 REQUEST_REFUSED e a mensagem fixa, sem categoria nem pedido', () => {
    const error = requestRefusedError('sexual_content');
    expect([error.status, error.code, error.message]).toEqual([
      422,
      'REQUEST_REFUSED',
      'Não posso atender a essa solicitação. Posso ajudar com outro assunto permitido.',
    ]);
    expect(error.details).toEqual({});
    expect(requestRefusedError('suicide').message).toContain('CVV pelo 188');
  });

  it('contador de recusas cheio: 429 TOO_MANY_REFUSALS com espera', () => {
    const error = tooManyRefusalsError(600);
    expect([error.status, error.code]).toEqual([429, 'TOO_MANY_REFUSALS']);
    expect(error.details).toEqual({ retryAfterSeconds: 600 });
  });

  it('teto diário do usuário: 429 SAFETY_DAILY_LIMIT até o reset', () => {
    const error = safetyDailyLimitError(3600);
    expect([error.status, error.code]).toEqual([429, 'SAFETY_DAILY_LIMIT']);
    expect(error.details).toEqual({ retryAfterSeconds: 3600 });
  });

  it('classificação indisponível ou teto global: 503 SAFETY_UNAVAILABLE', () => {
    const error = safetyUnavailableError();
    expect([error.status, error.code]).toEqual([503, 'SAFETY_UNAVAILABLE']);
  });

  it('conversão da imagem falhou: 422 IMAGE_DESCRIPTION_FAILED com a mensagem decidida (#85)', async () => {
    const response = await request(appThatThrows(imageDescriptionFailedError())).get('/fail');

    expect(response.status).toBe(422);
    expect(apiErrorSchema.parse(response.body)).toEqual({
      code: 'IMAGE_DESCRIPTION_FAILED',
      message: 'Não foi possível ler a imagem. Tente de novo ou escolha um modelo com visão.',
    });
  });
});
