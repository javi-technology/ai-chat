import type { RequestListener } from 'node:http';
import request from 'supertest';
import { createApp } from './app';
import {
  api,
  completeAccountDeletions,
  reconcileReservations,
  revisarAssinaturas,
  sincronizarModelos,
} from './index';
import * as functions from './index';

// O app continua o real; o espião só mostra com que dependências ele nasce.
vi.mock('./app', async (importOriginal) => {
  const original = await importOriginal<typeof import('./app')>();
  return { ...original, createApp: vi.fn(original.createApp) };
});

/** Lido já na importação: o histórico do espião é limpo antes de cada teste. */
const apiDeps = vi.mocked(createApp).mock.calls[0]?.[0];

const HOSTING_HOSTS = ['javi-chat.web.app', 'javi-chat.firebaseapp.com'];
/** Saem junto com o `LEGACY_HOSTING_ORIGINS`, quando o site antigo for desativado. */
const LEGACY_HOSTING_HOSTS = ['ai-chat-javi.web.app', 'ai-chat-javi.firebaseapp.com'];

/** A função `api` como servidor HTTP do supertest (o Express completa o `req`). */
const apiServer: RequestListener = (req, res) => {
  void api(req as Parameters<typeof api>[0], res as Parameters<typeof api>[1]);
};

describe('api', () => {
  it('é uma função HTTPS publicada em us-central1', () => {
    expect(api.__endpoint.httpsTrigger).toBeDefined();
    expect(api.__endpoint.region).toEqual(['us-central1']);
  });

  it('recebe o segredo do HMAC do IP, as chaves da OpenRouter, a chave e o segredo do webhook da Stripe', () => {
    expect(api.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'IP_HASH_SECRET' }),
      expect.objectContaining({ key: 'OPENROUTER_API_KEY' }),
      expect.objectContaining({ key: 'OPENROUTER_SAFETY_API_KEY' }),
      expect.objectContaining({ key: 'STRIPE_SECRET_KEY' }),
      expect.objectContaining({ key: 'STRIPE_WEBHOOK_SECRET' }),
    ]);
  });

  it('confere a assinatura do webhook da Stripe na rota POST /webhooks/stripe (#111)', async () => {
    expect(apiDeps?.billing?.verifyEvent).toBeTypeOf('function');
    const response = await request(apiServer)
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send('{}');
    // Cobrança desligada sem BILLING_ENABLED: a rota existe e recusa sem processar.
    expect(response.status).toBe(503);
  });

  it('nasce com a cobrança desligada sem BILLING_ENABLED e volta do checkout ao site javi-chat (#10)', () => {
    expect(apiDeps?.billing?.enabled()).toBe(false);
    expect(apiDeps?.billing?.appBaseUrl).toBe('https://javi-chat.web.app');
  });

  it('usa a configuração do ADR 0001: 900 s, concorrência 80, 1 vCPU e 512 MiB', () => {
    expect(api.__endpoint).toMatchObject({
      timeoutSeconds: 900,
      concurrency: 80,
      cpu: 1,
      availableMemoryMb: 512,
    });
  });

  it.each([...HOSTING_HOSTS, ...LEGACY_HOSTING_HOSTS])(
    'libera o CORS para o site do Hosting e para o antigo, na transição (%s)',
    async (host) => {
      const origin = `https://${host}`;
      const response = await request(apiServer).options('/me').set('Origin', origin);

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
    },
  );

  it('protege os hosts do Hosting, novos e antigos, nas respostas do chat', () => {
    expect(apiDeps?.protectedValues?.()).toEqual(
      expect.arrayContaining([...HOSTING_HOSTS, ...LEGACY_HOSTING_HOSTS]),
    );
  });

  it('não libera o CORS para um site ai-chat, que não é do projeto', async () => {
    const response = await request(apiServer)
      .options('/me')
      .set('Origin', 'https://ai-chat.web.app');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('reconcileReservations', () => {
  it('roda uma vez por dia, às 04:00 de Brasília, em us-central1 com a chave da OpenRouter', () => {
    expect(reconcileReservations.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '0 4 * * *',
      timeZone: 'America/Sao_Paulo',
    });
    expect(reconcileReservations.__endpoint.region).toEqual(['us-central1']);
    expect(reconcileReservations.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'OPENROUTER_API_KEY' }),
    ]);
  });

  it('roda em no máximo uma instância, para as rodadas não se sobreporem', () => {
    expect(reconcileReservations.__endpoint).toMatchObject({ maxInstances: 1, concurrency: 1 });
  });
});

describe('completeAccountDeletions', () => {
  it('conclui as exclusões pendentes uma vez por semana, domingo às 04:30 de Brasília, em us-central1', () => {
    expect(completeAccountDeletions.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '30 4 * * 0',
      timeZone: 'America/Sao_Paulo',
    });
    expect(completeAccountDeletions.__endpoint.region).toEqual(['us-central1']);
  });

  it('recebe a chave da Stripe, para cancelar a assinatura de quem excluiu a conta (#10)', () => {
    expect(completeAccountDeletions.__endpoint.secretEnvironmentVariables).toEqual([
      { key: 'STRIPE_SECRET_KEY' },
    ]);
  });
});

describe('sincronizarModelos', () => {
  it('roda todo dia às 03:00 de Brasília em us-central1, sem segredo (GET /models é público)', () => {
    expect(sincronizarModelos.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '0 3 * * *',
      timeZone: 'America/Sao_Paulo',
    });
    expect(sincronizarModelos.__endpoint.region).toEqual(['us-central1']);
    expect(sincronizarModelos.__endpoint.secretEnvironmentVariables).toBeUndefined();
  });

  it('roda em uma instância por vez e tenta de novo depois de falha, com intervalo', () => {
    expect(sincronizarModelos.__endpoint).toMatchObject({ maxInstances: 1, concurrency: 1 });
    expect(sincronizarModelos.__endpoint.scheduleTrigger?.retryConfig).toMatchObject({
      retryCount: 3,
      minBackoffSeconds: 600,
    });
  });
});

describe('stripeWebhook (#111)', () => {
  it('não é mais uma função separada: o webhook vive na API', () => {
    expect(functions).not.toHaveProperty('stripeWebhook');
  });
});

describe('revisarAssinaturas (#10)', () => {
  it('revisa de hora em hora, em uma instância, o fim da carência, do cancelamento e da concessão', () => {
    expect(revisarAssinaturas.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '15 * * * *',
      timeZone: 'America/Sao_Paulo',
    });
    expect(revisarAssinaturas.__endpoint.region).toEqual(['us-central1']);
    expect(revisarAssinaturas.__endpoint).toMatchObject({ maxInstances: 1, concurrency: 1 });
  });

  it('recebe a chave da Stripe, para cancelar a assinatura no fim da carência', () => {
    expect(revisarAssinaturas.__endpoint.secretEnvironmentVariables).toEqual([
      { key: 'STRIPE_SECRET_KEY' },
    ]);
  });
});

describe('chatApi (#111)', () => {
  it('foi renomeada para api, o backend geral do sistema', () => {
    expect(functions).not.toHaveProperty('chatApi');
  });
});
