import express from 'express';
import request from 'supertest';
import { erroApiSchema, erroSaldoInsuficienteSchema } from '@ai-chat/shared';
import { ErroHttp, erroSaldoInsuficiente, tratadorDeErros } from './erros';

function appQueLanca(erro: unknown) {
  const app = express();
  app.get('/falha', () => {
    throw erro;
  });
  app.use(tratadorDeErros);
  return app;
}

describe('erroSaldoInsuficiente', () => {
  it('cria um ErroHttp 402 com code SALDO_INSUFICIENTE e as alternativas', () => {
    const erro = erroSaldoInsuficiente({ alternativeModels: ['barato'], topupAvailable: false });

    expect(erro).toBeInstanceOf(ErroHttp);
    expect(erro.status).toBe(402);
    expect(erro.code).toBe('SALDO_INSUFICIENTE');
  });
});

describe('tratadorDeErros', () => {
  it('responde o ErroHttp de negócio com status, code, message e detalhes', async () => {
    const resposta = await request(
      appQueLanca(erroSaldoInsuficiente({ alternativeModels: ['barato'], topupAvailable: false })),
    ).get('/falha');

    expect(resposta.status).toBe(402);
    expect(erroSaldoInsuficienteSchema.parse(resposta.body)).toEqual({
      code: 'SALDO_INSUFICIENTE',
      message: 'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
      alternativeModels: ['barato'],
      topupAvailable: false,
    });
  });

  it('não expõe a mensagem de um ErroHttp 5xx', async () => {
    const resposta = await request(
      appQueLanca(new ErroHttp(503, 'INDISPONIVEL', 'detalhe interno do provedor')),
    ).get('/falha');

    expect(resposta.status).toBe(503);
    expect(erroApiSchema.parse(resposta.body)).toEqual({
      code: 'INDISPONIVEL',
      message: 'Serviço temporariamente indisponível. Tente novamente.',
    });
  });

  it('responde 500 genérico para erro inesperado, sem detalhe interno', async () => {
    const resposta = await request(appQueLanca(new Error('stack secreta'))).get('/falha');

    expect(resposta.status).toBe(500);
    expect(resposta.body).toEqual({
      code: 'ERRO_INTERNO',
      message: 'Erro interno. Tente novamente.',
    });
  });
});
