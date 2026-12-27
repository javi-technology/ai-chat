import {
  BRAND_LABELS,
  type CatalogModel,
  type ModelFallback,
  type ServicePause,
} from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';

const MICROPOINTS_PER_POINT = 1_000_000;

/** Casas decimais normais dos pontos e as de um microponto exato. */
const POINTS_DECIMALS = 2;
const EXACT_DECIMALS = 6;

const POINTS = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: EXACT_DECIMALS });

/** Micropontos → pontos na tela, com até duas casas, arredondando para cima. */
export function formatPoints(micropoints: number, decimals = POINTS_DECIMALS): string {
  const scale = 10 ** decimals;
  return POINTS.format(Math.ceil(micropoints / (MICROPOINTS_PER_POINT / scale)) / scale);
}

/**
 * Pontos com a unidade (#151): um ponto exato fica no singular e por extenso
 * ("1 ponto"); o resto usa a unidade pedida ("1,5 pts", "0 pontos").
 */
export function pointsText(micropoints: number, unit: 'pontos' | 'pts' = 'pontos'): string {
  return withPointsUnit(formatPoints(micropoints), unit);
}

/** Pontos já formatados com a unidade, no singular quando são exatamente 1. */
export function withPointsUnit(points: string, unit: 'pontos' | 'pts' = 'pontos'): string {
  return `${points} ${points === '1' ? 'ponto' : unit}`;
}

/** O que distingue uma opção das outras da mesma marca (#102). */
export interface OptionLabel {
  /** Custo em pontos, com as casas que o separam dos vizinhos. */
  points: string;
  /** Posição entre opções de custo exato igual; `null` sem empate ou na última. */
  qualifier: string | null;
}

type PricedModel = Pick<CatalogModel, 'id' | 'brand' | 'indicativeMicropoints'>;

/** Menor número de casas que separa os custos diferentes que a tela mostraria iguais. */
function decimalsFor(costs: readonly number[]): number {
  const distinct = [...new Set(costs)];
  let decimals = POINTS_DECIMALS;
  while (
    decimals < EXACT_DECIMALS &&
    new Set(distinct.map((cost) => formatPoints(cost, decimals))).size < distinct.length
  ) {
    decimals += 1;
  }
  return decimals;
}

/**
 * Qualificador entre opções de custo exato igual, do plano mais alto para o
 * mais baixo (no máximo três, uma por plano). A última fica sem nada.
 */
function tieQualifier(position: number, total: number): string | null {
  if (position === total - 1) return null;
  return position === 0 ? 'Mais avançada' : 'Intermediária';
}

/**
 * Rótulo de cada opção, por id, na ordem do catálogo. O empate é pelo valor
 * já formatado: custos que só coincidem no arredondamento ganham casas; com o
 * custo exato igual, vale o qualificador de `tieQualifier`.
 */
export function optionLabels(models: readonly PricedModel[]): Map<string, OptionLabel> {
  return new Map(
    models.map((model) => {
      const cost = model.indicativeMicropoints;
      const tied = models.filter(
        (other) =>
          other.brand === model.brand &&
          formatPoints(other.indicativeMicropoints) === formatPoints(cost),
      );
      const same = tied.filter((other) => other.indicativeMicropoints === cost);
      const decimals = decimalsFor(tied.map((other) => other.indicativeMicropoints));
      return [
        model.id,
        {
          points: formatPoints(cost, decimals),
          qualifier: tieQualifier(same.indexOf(model), same.length),
        },
      ];
    }),
  );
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

/** Faixa da pausa pelo limite diário (#132), sem valor nem motivo interno. */
export function servicePauseText({ scope, paidBalance }: ServicePause): string {
  // Só um aviso: a conta Free segue com o saldo pago.
  if (paidBalance) {
    return (
      'A franquia grátis do plano Free atingiu o limite de hoje e volta à meia-noite (horário de Brasília). ' +
      'Seu saldo pago continua funcionando.'
    );
  }
  const paused =
    scope === 'free'
      ? 'O uso grátis do plano Free atingiu o limite de hoje e volta'
      : 'O javi-chat atingiu o limite de uso de hoje e volta a funcionar';
  return (
    `${paused} à meia-noite (horário de Brasília). ` +
    (scope === 'free' ? 'Com saldo pago você continua usando. ' : '') +
    'Seu texto fica no campo enquanto esta página estiver aberta.'
  );
}

/** Aviso de que outro modelo respondeu no lugar do escolhido (#131), só pela marca. */
export function fallbackNotice({ requested, served }: ModelFallback): string {
  const chosen = BRAND_LABELS[requested];
  const answer = served === requested ? `de outro modelo ${chosen}` : `do ${BRAND_LABELS[served]}`;
  return `O modelo que você escolheu (${chosen}) não respondeu. Esta resposta é ${answer} e foi cobrada pelo preço dele.`;
}

/** Resposta de uma página aberta antes de a franquia do Free parar (#132). */
export const PAID_REPLY_NOTICE =
  'Esta resposta foi cobrada do seu saldo pago, porque a franquia grátis do plano Free atingiu o limite de hoje.';

const UNAVAILABLE = 'O chat está indisponível no momento. Tente de novo em alguns minutos.';
const SERVICE_BUSY =
  'O chat está com muitos pedidos agora. Espere alguns segundos e tente de novo.';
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
  const topup = error.details['topupAvailable'] === true;
  // Franquia do Free parada (#132): só o saldo pago contava.
  if (error.details['paidOnly'] === true) {
    const paid = 'Seu saldo pago não cobre esta mensagem.';
    if (names.length > 0) return `${paid} Escolha um modelo mais barato: ${names.join(', ')}.`;
    return topup ? `${paid} Faça uma recarga para continuar.` : paid;
  }
  if (names.length > 0) {
    return `Saldo insuficiente para esta mensagem. Escolha um modelo mais barato: ${names.join(', ')}.`;
  }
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
  if (error.code === 'SERVICE_BUSY') return SERVICE_BUSY;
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

/** Imagens grátis que restam hoje no Free (#151): "5 imagens grátis hoje.". */
export function freeImagesLeftText(remaining: number): string {
  return remaining === 1 ? '1 imagem grátis hoje.' : `${String(remaining)} imagens grátis hoje.`;
}

/** As imagens grátis do dia acabaram, pelo limite: "As 5 imagens grátis de hoje acabaram.". */
export function freeImagesGoneText(limit: number): string {
  return limit === 1
    ? 'A imagem grátis de hoje acabou.'
    : `As ${String(limit)} imagens grátis de hoje acabaram.`;
}

/**
 * Por que a imagem não pode ser gerada agora (#126, #151): o aviso do
 * compositor e o motivo dos botões indisponíveis (#152) usam este mesmo texto.
 */
export function imageBlockText(
  block: { kind: 'free-used'; limit: number } | { kind: 'balance' },
  worstCaseMicropoints: number,
  balanceMicropoints: number,
): string {
  const cost = pointsText(worstCaseMicropoints, 'pts');
  const balance = pointsText(balanceMicropoints, 'pts');
  if (block.kind === 'free-used') {
    return (
      `${freeImagesGoneText(block.limit)} Uma nova custa até ~${cost} e você tem ${balance}. ` +
      'As grátis voltam à meia-noite (horário de Brasília). Faça uma recarga para continuar.'
    );
  }
  return `Saldo insuficiente para gerar uma imagem (até ~${cost}; você tem ${balance}). Recarregue para gerar.`;
}

/** Anúncio do leitor de tela depois de uma imagem grátis entregue (#151). */
export function freeImagesAnnouncement(remaining: number): string {
  if (remaining === 0) return 'As imagens grátis de hoje acabaram.';
  return remaining === 1
    ? 'Resta 1 imagem grátis hoje.'
    : `Restam ${String(remaining)} imagens grátis hoje.`;
}

/** Recusa da moderação na geração de imagem (#126), com ou sem categoria. */
const IMAGE_MODERATION = 'Não foi possível gerar esta imagem. Tente descrever de outro jeito.';
const IMAGE_MODERATION_CODES = new Set(['REQUEST_REFUSED', 'CONTENT_BLOCKED']);
/** Mensagens da API da geração de imagem que já falam com o usuário. */
const IMAGE_USER_MESSAGES = new Set([
  'IMAGE_NOT_GENERATED',
  'IMAGE_GENERATION_TIMEOUT',
  'IMAGE_GENERATION_UNAVAILABLE',
  'INSUFFICIENT_BALANCE',
]);
const NOTHING_CHARGED = 'Nada foi cobrado.';
/** Abertura de toda falha ou recusa da imagem confirmada pela API (#152, texto da Ateliê). */
export const IMAGE_NOT_GENERATED = 'A imagem não foi gerada e nada foi cobrado.';

function withNothingCharged(text: string): string {
  const reason = text.replace(NOTHING_CHARGED, '').replace(/\s+/g, ' ').trim();
  return reason === '' ? IMAGE_NOT_GENERATED : `${IMAGE_NOT_GENERATED} ${reason}`;
}

/** Falha de rede antes do `start` da geração de imagem (#126). */
const IMAGE_UNCONFIRMED =
  'Não foi possível confirmar o envio. Confira a conversa antes de tentar de novo.';

/**
 * Erro da geração de imagem antes do `start` (#126). Resposta da API (recusa
 * ou falha antes de gerar) nunca cobra, e a mensagem diz isso; falha de rede
 * não tem essa garantia e pede para conferir a conversa antes de repetir.
 */
export function imageErrorMessage(error: unknown, modelNames: ReadonlyMap<string, string>): string {
  if (!(error instanceof ApiRequestError) || error.status === 0) return IMAGE_UNCONFIRMED;
  if (IMAGE_MODERATION_CODES.has(error.code)) return withNothingCharged(IMAGE_MODERATION);
  if (IMAGE_USER_MESSAGES.has(error.code) || error.details['paidOnly'] === true) {
    return withNothingCharged(error.message);
  }
  return withNothingCharged(chatErrorMessage(error, modelNames));
}

/** Evento `error` da geração de imagem depois do `start` (#126). */
export function imageStreamErrorMessage(
  code: string,
  message: string,
  modelNames: ReadonlyMap<string, string>,
): string {
  if (IMAGE_MODERATION_CODES.has(code)) return withNothingCharged(IMAGE_MODERATION);
  if (IMAGE_USER_MESSAGES.has(code)) return withNothingCharged(message);
  return withNothingCharged(streamErrorMessage(code, message, modelNames));
}
