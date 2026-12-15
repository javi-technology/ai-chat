import { ApiRequestError } from '../../core/api/account-api';

const MICROPOINTS_PER_POINT = 1_000_000;

const POINTS = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });

/** Micropontos → pontos na tela, com até duas casas, arredondando para cima. */
export function formatPoints(micropoints: number): string {
  const hundredths = Math.ceil(micropoints / (MICROPOINTS_PER_POINT / 100));
  return POINTS.format(hundredths / 100);
}

const SAO_PAULO_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Dia `AAAA-MM-DD` em America/Sao_Paulo, o mesmo da marca da cota do Free. */
export function saoPauloDay(date: Date): string {
  return SAO_PAULO_DAY.format(date);
}

const SAO_PAULO_DATE = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Data `dd/mm/aaaa` em America/Sao_Paulo (validade dos pacotes, #91). */
export function formatDate(date: Date): string {
  return SAO_PAULO_DATE.format(date);
}

const UNAVAILABLE = 'O chat está indisponível no momento. Tente de novo em alguns minutos.';
const MODEL_UNAVAILABLE = 'Este modelo está indisponível no momento. Escolha outro modelo.';
const MODEL_NOT_IN_PLAN =
  'Os modelos disponíveis mudaram com o seu saldo. Escolha um e envie de novo.';
const SAFETY_UNAVAILABLE =
  'Não foi possível verificar esta mensagem agora. Tente de novo em alguns minutos.';

/** Erros do stream cuja mensagem da API é feita para o usuário (recusa e limites, #57). */
const STREAM_USER_MESSAGES = new Set([
  'REQUEST_REFUSED',
  'TOO_MANY_REFUSALS',
  'SAFETY_DAILY_LIMIT',
  'CONTEXT_TOO_LONG',
]);

/**
 * `402`: com alternativa, só sugere o modelo mais barato e lista os que cabem;
 * sem alternativa, só avisa que nenhum cabe (com recarga quando existir). As
 * duas mensagens juntas se contradiriam.
 */
function insufficientBalanceText(
  error: ApiRequestError,
  modelNames: ReadonlyMap<string, string>,
): string {
  const ids = error.details['alternativeModels'];
  const names = (Array.isArray(ids) ? ids : [])
    .map((id) => (typeof id === 'string' ? modelNames.get(id) : undefined))
    .filter((name) => name !== undefined);
  if (names.length > 0) {
    return `Saldo insuficiente para esta mensagem. Escolha um modelo mais barato: ${names.join(', ')}.`;
  }
  const topup = error.details['topupAvailable'] === true;
  return topup
    ? 'Nenhum modelo cabe no seu saldo agora. Faça uma recarga para continuar.'
    : 'Nenhum modelo cabe no seu saldo agora.';
}

/**
 * Mensagem em pt-BR para uma falha do envio. Os 4xx trazem a mensagem da API;
 * nos 5xx a API não expõe detalhe, então a tela usa a sua.
 */
export function chatErrorMessage(error: unknown, modelNames: ReadonlyMap<string, string>): string {
  if (!(error instanceof ApiRequestError)) return UNAVAILABLE;
  if (error.code === 'INSUFFICIENT_BALANCE') {
    return insufficientBalanceText(error, modelNames);
  }
  if (error.code === 'MODEL_UNAVAILABLE') return MODEL_UNAVAILABLE;
  if (error.code === 'MODEL_NOT_IN_PLAN') return MODEL_NOT_IN_PLAN;
  if (error.code === 'SAFETY_UNAVAILABLE') return SAFETY_UNAVAILABLE;
  if (error.code === 'NETWORK_ERROR' || (error.status >= 400 && error.status < 500)) {
    return error.message;
  }
  return UNAVAILABLE;
}

/**
 * Mensagem de um evento `error` do stream. Recusa e limites da verificação
 * de segurança trazem a mensagem da API; o resto segue a regra dos 5xx.
 */
export function streamErrorMessage(
  code: string,
  message: string,
  modelNames: ReadonlyMap<string, string>,
): string {
  if (STREAM_USER_MESSAGES.has(code)) return message;
  return chatErrorMessage(new ApiRequestError(code, message, 503), modelNames);
}
