import request from 'supertest';
import { healthResponseSchema } from '@ai-chat/shared';
import type { Firestore } from 'firebase-admin/firestore';
import { createApp, type AppDeps } from './app';
import { fakeVerifyIdToken } from './testing/auth';

/** As rotas testadas aqui não tocam no banco. */
const deps: AppDeps = {
  db: {} as unknown as Firestore,
  verifyIdToken: fakeVerifyIdToken,
  ipHashSecret: () => 'segredo-de-teste',
  sendOobEmail: () => Promise.resolve(),
  openrouterApiKey: () => 'sk-test',
};

describe('createApp', () => {
  it('responde GET /health com 200 e o contrato de saúde', async () => {
    const response = await request(createApp(deps)).get('/health');

    expect(response.status).toBe(200);
    expect(healthResponseSchema.parse(response.body)).toEqual({ status: 'ok' });
  });

  it('responde 404 com código e mensagem em pt-BR para rota desconhecida', async () => {
    const response = await request(createApp(deps)).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      code: 'ROUTE_NOT_FOUND',
      message: 'Rota não encontrada.',
    });
  });

  it('responde o preflight de CORS das origens configuradas', async () => {
    const response = await request(
      createApp({ ...deps, allowedOrigins: ['https://ai-chat.web.app'] }),
    )
      .options('/me')
      .set('Origin', 'https://ai-chat.web.app')
      .set('Access-Control-Request-Method', 'DELETE');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('https://ai-chat.web.app');
  });
});
