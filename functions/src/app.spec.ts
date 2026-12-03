import request from 'supertest';
import { healthResponseSchema } from '@ai-chat/shared';
import { createApp } from './app';

describe('createApp', () => {
  it('responde GET /health com 200 e o contrato de saúde', async () => {
    const response = await request(createApp()).get('/health');

    expect(response.status).toBe(200);
    expect(healthResponseSchema.parse(response.body)).toEqual({ status: 'ok' });
  });

  it('responde 404 com código e mensagem em pt-BR para rota desconhecida', async () => {
    const response = await request(createApp()).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      code: 'ROUTE_NOT_FOUND',
      message: 'Rota não encontrada.',
    });
  });
});
