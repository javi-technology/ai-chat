import express, { type Express } from 'express';
import type { HealthResponse } from '@ai-chat/shared';

/** App Express servido pela função `chatApi`. As rotas do chat entram nas próximas issues. */
export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => {
    const body: HealthResponse = { status: 'ok' };
    res.json(body);
  });

  app.use((_req, res) => {
    res.status(404).json({ code: 'ROUTE_NOT_FOUND', message: 'Rota não encontrada.' });
  });

  return app;
}
