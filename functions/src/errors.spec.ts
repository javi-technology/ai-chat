import express from 'express';
import request from 'supertest';
import { apiErrorSchema, insufficientBalanceErrorSchema } from '@ai-chat/shared';
import { HttpError, insufficientBalanceError, errorHandler } from './errors';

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
