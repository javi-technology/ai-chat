import { ApiRequestError } from './account-api';

const UNKNOWN_MESSAGE = 'Não foi possível concluir. Tente de novo.';

/** Mensagem para a tela: a da API (pt-BR) ou uma genérica. */
export function apiErrorMessage(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : UNKNOWN_MESSAGE;
}
