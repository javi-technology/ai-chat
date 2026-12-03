import request from 'supertest';
import { respostaSaudeSchema } from '@ai-chat/shared';
import { criarApp } from './app';

describe('criarApp', () => {
  it('responde GET /saude com 200 e o contrato de saúde', async () => {
    const resposta = await request(criarApp()).get('/saude');

    expect(resposta.status).toBe(200);
    expect(respostaSaudeSchema.parse(resposta.body)).toEqual({ status: 'ok' });
  });

  it('responde 404 com código e mensagem em pt-BR para rota desconhecida', async () => {
    const resposta = await request(criarApp()).get('/nao-existe');

    expect(resposta.status).toBe(404);
    expect(resposta.body).toEqual({
      code: 'ROTA_NAO_ENCONTRADA',
      message: 'Rota não encontrada.',
    });
  });
});
