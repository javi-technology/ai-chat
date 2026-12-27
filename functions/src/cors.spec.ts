import express from 'express';
import request from 'supertest';
import { corsFor } from './cors';

function app() {
  const server = express();
  server.use(corsFor(['https://javi-chat.web.app']));
  server.get('/me', (_req, res) => {
    res.json({ ok: true });
  });
  return server;
}

describe('corsFor', () => {
  it('libera a origem permitida e responde o preflight com 204', async () => {
    const response = await request(app())
      .options('/me')
      .set('Origin', 'https://javi-chat.web.app')
      .set('Access-Control-Request-Method', 'DELETE');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('https://javi-chat.web.app');
    expect(response.headers['access-control-allow-methods']).toBe('GET, POST, PUT, PATCH, DELETE');
    expect(response.headers['access-control-allow-headers']).toBe('Authorization, Content-Type');
    expect(response.headers['vary']).toContain('Origin');
  });

  it('marca a resposta normal da origem permitida', async () => {
    const response = await request(app()).get('/me').set('Origin', 'https://javi-chat.web.app');

    expect(response.headers['access-control-allow-origin']).toBe('https://javi-chat.web.app');
  });

  it('não libera outra origem', async () => {
    const response = await request(app())
      .options('/me')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'DELETE');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
