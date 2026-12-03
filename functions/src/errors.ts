import type { ErrorRequestHandler } from 'express';
import { logger } from 'firebase-functions';
import type { ApiError, InsufficientBalanceError } from '@ai-chat/shared';

type Details = Readonly<Record<string, unknown>>;

/**
 * Erro de negócio da API. 4xx expõe `message` (pt-BR) e os detalhes; 5xx
 * responde só o `code` com mensagem genérica.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Details = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function insufficientBalanceError(
  alternatives: Pick<InsufficientBalanceError, 'alternativeModels' | 'topupAvailable'>,
): HttpError {
  return new HttpError(
    402,
    'INSUFFICIENT_BALANCE',
    'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
    alternatives,
  );
}

/** Reenvio de um `requestId` cuja reserva ainda está aberta. */
export function requestInProgressError(): HttpError {
  return new HttpError(
    409,
    'REQUEST_IN_PROGRESS',
    'Esta mensagem ainda está sendo processada. Aguarde a resposta.',
  );
}

/** Reenvio de um `requestId` cuja reserva já saiu de `open`. */
export function requestAlreadyProcessedError(): HttpError {
  return new HttpError(
    409,
    'REQUEST_ALREADY_PROCESSED',
    'Esta mensagem já foi processada. Envie de novo para tentar outra vez.',
  );
}

/** Sem token, token inválido, expirado ou revogado. */
export function unauthenticatedError(): HttpError {
  return new HttpError(401, 'UNAUTHENTICATED', 'Sessão inválida ou expirada. Entre novamente.');
}

/** Conta autenticada com e-mail ainda não verificado. */
export function emailNotVerifiedError(): HttpError {
  return new HttpError(
    403,
    'EMAIL_NOT_VERIFIED',
    'Confirme seu e-mail pelo link que enviamos antes de continuar.',
  );
}

const SERVER_ERROR_MESSAGE = 'Serviço temporariamente indisponível. Tente novamente.';

/**
 * Último middleware do app: converte erros no corpo `{ code, message }`.
 * O Express só reconhece tratador de erro com quatro parâmetros.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  if (error instanceof HttpError) {
    if (error.status >= 500) {
      logger.error('api.server_error', { code: error.code, method: req.method, path: req.path });
      const body: ApiError = { code: error.code, message: SERVER_ERROR_MESSAGE };
      res.status(error.status).json(body);
      return;
    }
    res.status(error.status).json({ ...error.details, code: error.code, message: error.message });
    return;
  }
  logger.error('api.unexpected_error', { method: req.method, path: req.path });
  const body: ApiError = { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente novamente.' };
  res.status(500).json(body);
};
