import type { ErrorRequestHandler } from 'express';
import { logger } from 'firebase-functions';
import type { ErroApi, ErroSaldoInsuficiente } from '@ai-chat/shared';

type Detalhes = Readonly<Record<string, unknown>>;

/**
 * Erro de negócio da API. 4xx expõe `message` (pt-BR) e os detalhes; 5xx
 * responde só o `code` com mensagem genérica.
 */
export class ErroHttp extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detalhes: Detalhes = {},
  ) {
    super(message);
    this.name = 'ErroHttp';
  }
}

export function erroSaldoInsuficiente(
  alternativas: Pick<ErroSaldoInsuficiente, 'alternativeModels' | 'topupAvailable'>,
): ErroHttp {
  return new ErroHttp(
    402,
    'SALDO_INSUFICIENTE',
    'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
    alternativas,
  );
}

const MENSAGEM_5XX = 'Serviço temporariamente indisponível. Tente novamente.';

/**
 * Último middleware do app: converte erros no corpo `{ code, message }`.
 * O Express só reconhece tratador de erro com quatro parâmetros.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const tratadorDeErros: ErrorRequestHandler = (erro: unknown, req, res, _next) => {
  if (erro instanceof ErroHttp) {
    if (erro.status >= 500) {
      logger.error('api.erro_servidor', { code: erro.code, method: req.method, path: req.path });
      const corpo: ErroApi = { code: erro.code, message: MENSAGEM_5XX };
      res.status(erro.status).json(corpo);
      return;
    }
    res.status(erro.status).json({ ...erro.detalhes, code: erro.code, message: erro.message });
    return;
  }
  logger.error('api.erro_inesperado', { method: req.method, path: req.path });
  const corpo: ErroApi = { code: 'ERRO_INTERNO', message: 'Erro interno. Tente novamente.' };
  res.status(500).json(corpo);
};
