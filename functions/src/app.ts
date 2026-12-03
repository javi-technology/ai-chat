import express, { type Express } from 'express';
import type { RespostaSaude } from '@ai-chat/shared';

/** App Express servido pela função `chatApi`. As rotas do chat entram nas próximas issues. */
export function criarApp(): Express {
  const app = express();
  app.disable('x-powered-by');

  app.get('/saude', (_req, res) => {
    const corpo: RespostaSaude = { status: 'ok' };
    res.json(corpo);
  });

  app.use((_req, res) => {
    res.status(404).json({ code: 'ROTA_NAO_ENCONTRADA', message: 'Rota não encontrada.' });
  });

  return app;
}
