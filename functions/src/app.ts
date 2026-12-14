import express, { type Express } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import type { HealthResponse } from '@ai-chat/shared';
import { accountRoutes } from './account/routes';
import type { VerifyIdToken } from './auth/authenticate';
import { authEmailRoutes } from './auth/email-routes';
import type { SendOobEmail } from './auth/oob-email';
import { openRouterImageDescriber, type ImageDescriber } from './chat/image-description';
import { chatRoutes } from './chat/routes';
import { corsFor } from './cors';
import { errorHandler } from './errors';

/** Dependências externas do app, injetadas para os testes. */
export interface AppDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  /** Segredo do HMAC do IP nos contadores de rate limit (`IP_HASH_SECRET`). */
  ipHashSecret: () => string;
  /** Pede ao Firebase os e-mails de nova senha e de verificação. */
  sendOobEmail: SendOobEmail;
  /** Chave da OpenRouter (`OPENROUTER_API_KEY`), lida só na hora da chamada. */
  openrouterApiKey: () => string;
  /** `fetch` da OpenRouter; os testes passam uma OpenRouter simulada. */
  openrouterFetch?: typeof fetch;
  /** Chave dedicada do classificador (`OPENROUTER_SAFETY_API_KEY`), com limite no provedor. */
  safetyApiKey: () => string;
  /** `fetch` do classificador; os testes passam um classificador simulado. */
  safetyFetch?: typeof fetch;
  /** Valores operacionais reais para o comparador local; nunca saem do servidor. */
  protectedValues?: () => readonly string[];
  /**
   * Conversor de imagem em texto para modelo sem visão (#85); padrão: a
   * OpenRouter, com a mesma chave do chat. Os testes passam um simulado.
   */
  imageDescriber?: ImageDescriber;
  now?: () => Date;
  /** Origens liberadas no CORS (site `ai-chat-javi` do Hosting). */
  allowedOrigins?: readonly string[];
}

/** App Express servido pela função `chatApi`. */
export function createApp({
  db,
  verifyIdToken,
  ipHashSecret,
  sendOobEmail,
  openrouterApiKey,
  openrouterFetch,
  safetyApiKey,
  safetyFetch,
  protectedValues = () => [],
  imageDescriber,
  now = () => new Date(),
  allowedOrigins = [],
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(corsFor(allowedOrigins));
  // Folga para `MAX_MESSAGE_CHARS` em UTF-8; acima disso, 413 MESSAGE_TOO_LONG.
  // No envio de mensagem, 2 MB: cabe também a imagem de até 700 KB em base64 (#83).
  // O parser geral pula o corpo já lido pelo da rota.
  app.post(['/messages', '/conversations/:id/messages'], express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    const body: HealthResponse = { status: 'ok' };
    res.json(body);
  });

  app.use(accountRoutes({ db, verifyIdToken, ipHashSecret, now }));
  app.use(authEmailRoutes({ db, verifyIdToken, ipHashSecret, now, sendOobEmail }));
  app.use(
    chatRoutes({
      db,
      verifyIdToken,
      now,
      ipHashSecret,
      openrouterApiKey,
      ...(openrouterFetch ? { openrouterFetch } : {}),
      safetyApiKey,
      ...(safetyFetch ? { safetyFetch } : {}),
      protectedValues,
      imageDescriber:
        imageDescriber ??
        openRouterImageDescriber({
          apiKey: openrouterApiKey,
          ...(openrouterFetch ? { fetch: openrouterFetch } : {}),
        }),
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({ code: 'ROUTE_NOT_FOUND', message: 'Rota não encontrada.' });
  });
  app.use(errorHandler);

  return app;
}
