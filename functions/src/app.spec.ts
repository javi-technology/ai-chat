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
  safetyApiKey: () => 'sk-safety-test',
};

describe('createApp', () => {
  it('responde GET /health com 200 e o contrato de saúde', async () => {
    const response = await request(createApp(deps)).get('/health');

    expect(response.status).toBe(200);
    expect(healthResponseSchema.parse(response.body)).toEqual({ status: 'ok' });
  });

  it('publica as rotas de cobrança e da equipe, que exigem login (#10, #135)', async () => {
    for (const [method, path] of [
      ['get', '/billing'],
      ['post', '/billing/checkout'],
      ['post', '/admin/grants/plan'],
      ['post', '/admin/grants/credits'],
      ['get', '/admin/reports/monthly/2026-12'],
      ['get', '/admin/reports/monthly/2026-12/parameters'],
      ['put', '/admin/reports/monthly/2026-12/parameters'],
    ] as const) {
      const response = await request(createApp(deps))[method](path);
      expect(response.status).toBe(401);
    }
  });

  it('responde 404 com código e mensagem em pt-BR para rota desconhecida', async () => {
    const response = await request(createApp(deps)).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      code: 'ROUTE_NOT_FOUND',
      message: 'Rota não encontrada.',
    });
  });

  it('corpo grande demais vira 413 MESSAGE_TOO_LONG em pt-BR, não 500', async () => {
    const response = await request(createApp(deps))
      .post('/conversations/c1/messages')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ content: 'a'.repeat(2_100_000) }));

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      code: 'MESSAGE_TOO_LONG',
      message: 'Sua mensagem passou de 100.000 caracteres. Encurte e tente de novo.',
    });
  });

  it.each(['/messages', '/conversations/c1/messages'])(
    'POST %s aceita corpo de até 2 MB (imagem de 700 KB em base64 + texto, #83)',
    async (path) => {
      const response = await request(createApp(deps))
        .post(path)
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ content: 'a'.repeat(1_900_000) }));

      // Passa do parser e para na autenticação.
      expect(response.status).toBe(401);
    },
  );

  it('as outras rotas seguem com o limite de 1 MB', async () => {
    const response = await request(createApp(deps))
      .post('/me')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ content: 'a'.repeat(1_100_000) }));

    expect(response.status).toBe(413);
  });

  it('responde o preflight de CORS das origens configuradas', async () => {
    const response = await request(
      createApp({ ...deps, allowedOrigins: ['https://javi-chat.web.app'] }),
    )
      .options('/me')
      .set('Origin', 'https://javi-chat.web.app')
      .set('Access-Control-Request-Method', 'DELETE');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('https://javi-chat.web.app');
  });
});
