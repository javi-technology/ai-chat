import type { RequestListener } from 'node:http';
import request from 'supertest';
import { chatApi, completeAccountDeletions, reconcileReservations } from './index';

/** A `chatApi` como servidor HTTP do supertest (o Express completa o `req`). */
const chatApiServer: RequestListener = (req, res) => {
  void chatApi(req as Parameters<typeof chatApi>[0], res as Parameters<typeof chatApi>[1]);
};

describe('chatApi', () => {
  it('é uma função HTTPS publicada em southamerica-east1', () => {
    expect(chatApi.__endpoint.httpsTrigger).toBeDefined();
    expect(chatApi.__endpoint.region).toEqual(['southamerica-east1']);
  });

  it('recebe o segredo do HMAC do IP e a chave da OpenRouter', () => {
    expect(chatApi.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'IP_HASH_SECRET' }),
      expect.objectContaining({ key: 'OPENROUTER_API_KEY' }),
    ]);
  });

  it('usa a configuração do ADR 0001: 900 s, concorrência 80, 1 vCPU e 512 MiB', () => {
    expect(chatApi.__endpoint).toMatchObject({
      timeoutSeconds: 900,
      concurrency: 80,
      cpu: 1,
      availableMemoryMb: 512,
    });
  });

  it.each(['https://ai-chat-javi.web.app', 'https://ai-chat-javi.firebaseapp.com'])(
    'libera o CORS para o site ai-chat-javi do Hosting (%s)',
    async (origin) => {
      const response = await request(chatApiServer).options('/me').set('Origin', origin);

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
    },
  );

  it('não libera o CORS para o site antigo ai-chat', async () => {
    const response = await request(chatApiServer)
      .options('/me')
      .set('Origin', 'https://ai-chat.web.app');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('reconcileReservations', () => {
  it('roda a cada minuto em southamerica-east1 com a chave da OpenRouter', () => {
    expect(reconcileReservations.__endpoint.scheduleTrigger?.schedule).toBe('every 1 minutes');
    expect(reconcileReservations.__endpoint.region).toEqual(['southamerica-east1']);
    expect(reconcileReservations.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'OPENROUTER_API_KEY' }),
    ]);
  });
});

describe('completeAccountDeletions', () => {
  it('conclui as exclusões pendentes a cada 10 minutos em southamerica-east1', () => {
    expect(completeAccountDeletions.__endpoint.scheduleTrigger?.schedule).toBe('every 10 minutes');
    expect(completeAccountDeletions.__endpoint.region).toEqual(['southamerica-east1']);
  });
});
