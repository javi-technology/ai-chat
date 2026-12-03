import { ApiRequestError } from '../../core/api/account-api';

const MICROPOINTS_PER_POINT = 1_000_000;

const POINTS = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });

/** Micropontos → pontos na tela, com até duas casas, arredondando para cima. */
export function formatPoints(micropoints: number): string {
  const hundredths = Math.ceil(micropoints / (MICROPOINTS_PER_POINT / 100));
  return POINTS.format(hundredths / 100);
}

const UNAVAILABLE = 'O chat está indisponível no momento. Tente de novo em alguns minutos.';
const MODEL_UNAVAILABLE = 'Este modelo está indisponível no momento. Escolha outro modelo.';

function alternativesText(error: ApiRequestError, modelNames: ReadonlyMap<string, string>): string {
  const ids = error.details['alternativeModels'];
  const names = (Array.isArray(ids) ? ids : [])
    .map((id) => (typeof id === 'string' ? modelNames.get(id) : undefined))
    .filter((name) => name !== undefined);
  return names.length > 0
    ? ` Cabem no seu saldo: ${names.join(', ')}.`
    : ' Nenhum modelo cabe no seu saldo agora.';
}

/**
 * Mensagem em pt-BR para uma falha do envio. Os 4xx trazem a mensagem da API;
 * nos 5xx a API não expõe detalhe, então a tela usa a sua.
 */
export function chatErrorMessage(error: unknown, modelNames: ReadonlyMap<string, string>): string {
  if (!(error instanceof ApiRequestError)) return UNAVAILABLE;
  if (error.code === 'INSUFFICIENT_BALANCE') {
    return `${error.message}${alternativesText(error, modelNames)}`;
  }
  if (error.code === 'MODEL_UNAVAILABLE') return MODEL_UNAVAILABLE;
  if (error.code === 'NETWORK_ERROR' || (error.status >= 400 && error.status < 500)) {
    return error.message;
  }
  return UNAVAILABLE;
}
