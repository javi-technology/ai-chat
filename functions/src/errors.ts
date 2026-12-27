import type { ErrorRequestHandler } from 'express';
import { logger } from 'firebase-functions';
import {
  MAX_MESSAGE_CHARS,
  type ApiError,
  type InsufficientBalanceError,
  type MessageAlreadySentError,
  type ServicePause,
} from '@ai-chat/shared';
import { refusalMessage, type BlockCategory } from './safety/policy';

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
  alternatives: Pick<InsufficientBalanceError, 'alternativeModels' | 'topupAvailable' | 'paidOnly'>,
): HttpError {
  return new HttpError(
    402,
    'INSUFFICIENT_BALANCE',
    alternatives.paidOnly
      ? 'Seu saldo pago não cobre esta mensagem.'
      : 'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
    alternatives,
  );
}

/** Reenvio de um `requestId` cuja reserva ainda está aberta e no prazo. */
export function requestInProgressError(): HttpError {
  return new HttpError(
    409,
    'REQUEST_IN_PROGRESS',
    'Esta mensagem ainda está sendo processada. Aguarde a resposta.',
  );
}

/** Reenvio de um `requestId` cuja reserva já saiu de `open` ou venceu. */
export function requestAlreadyProcessedError(): HttpError {
  return new HttpError(
    409,
    'REQUEST_ALREADY_PROCESSED',
    'Esta mensagem já foi processada. Envie de novo para tentar outra vez.',
  );
}

/**
 * Reenvio de uma `idempotencyKey` cuja mensagem já foi gravada (#123): o envio
 * anterior caiu depois de gravar e antes do `start`. Leva a conversa, para o
 * cliente abri-la em vez de prender o usuário no erro.
 */
export function messageAlreadySentError(
  conversationId: MessageAlreadySentError['conversationId'],
): HttpError {
  return new HttpError(
    409,
    'MESSAGE_ALREADY_SENT',
    'Esta mensagem já tinha sido enviada e está na conversa.',
    { conversationId },
  );
}

/**
 * Escolha num cartão de desambiguação (#152) que já foi escolhido ou
 * descartado, inclusive em outro dispositivo: nada é reservado nem gerado.
 */
export function imageIntentNotPendingError(): HttpError {
  return new HttpError(
    409,
    'IMAGE_INTENT_NOT_PENDING',
    'Essa pergunta já foi respondida ou descartada. Envie a mensagem de novo.',
  );
}

/**
 * Nova tentativa (#152) de uma descrição que não está mais à espera: já
 * respondida, tentada de novo (inclusive por outro clique) ou com outra
 * mensagem depois. Nada é reservado nem gerado.
 */
export function messageNotRetryableError(): HttpError {
  return new HttpError(
    409,
    'MESSAGE_NOT_RETRYABLE',
    'Essa mensagem já foi respondida. Envie de novo para tentar outra vez.',
  );
}

/** Já há `MAX_OPEN_STREAMS` respostas em andamento para o usuário (ADR 0001). */
export function tooManyStreamsError(): HttpError {
  return new HttpError(
    429,
    'TOO_MANY_STREAMS',
    'Você já tem respostas em andamento. Aguarde uma terminar para enviar outra.',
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

/** Cadastro sem o aceite dos termos de uso e da política de privacidade. */
export function termsNotAcceptedError(): HttpError {
  return new HttpError(
    400,
    'TERMS_NOT_ACCEPTED',
    'Aceite os termos de uso e a política de privacidade para continuar.',
  );
}

/** Sem `config/legal` válido o cadastro falha fechado: não grava aceite sem versão. */
export function termsVersionUnavailableError(): HttpError {
  return new HttpError(
    503,
    'TERMS_VERSION_UNAVAILABLE',
    'Versão dos termos indisponível no momento.',
  );
}

/** Conta do Auth sem `users/{uid}`: ainda não é usuário do ai-chat (ADR 0001). */
export function profileNotFoundError(): HttpError {
  return new HttpError(404, 'PROFILE_NOT_FOUND', 'Conta ainda não cadastrada no javi-chat.');
}

/** Rota do chat chamada por conta sem `users/{uid}` (cadastro e aceite pendentes). */
export function profileRequiredError(): HttpError {
  return new HttpError(
    403,
    'PROFILE_REQUIRED',
    'Conclua o cadastro no javi-chat e aceite os termos para continuar.',
  );
}

/** Exclusão de conta com mensagem em andamento ou custo ainda não acertado. */
export function accountDeletionBlockedError(): HttpError {
  return new HttpError(
    409,
    'ACCOUNT_DELETION_BLOCKED',
    'Há uma mensagem sendo processada. Tente excluir a conta de novo em instantes.',
  );
}

/** Corpo de `/auth/password-reset` sem e-mail válido. */
export function invalidEmailError(): HttpError {
  return new HttpError(400, 'INVALID_EMAIL', 'Informe um e-mail válido.');
}

/** Login sem e-mail (só telefone, por exemplo): não há o que verificar. */
export function emailMissingError(): HttpError {
  return new HttpError(400, 'EMAIL_MISSING', 'Sua conta não tem e-mail para confirmar.');
}

/** O Firebase não aceitou o envio do e-mail (permissão ou falha dele). */
export function emailServiceUnavailableError(): HttpError {
  return new HttpError(
    503,
    'EMAIL_SERVICE_UNAVAILABLE',
    'Não foi possível enviar o e-mail agora. Tente de novo em alguns minutos.',
  );
}

/** Exclusão anterior ainda não concluída (marcador `accountDeletions/{uid}`). */
export function accountDeletionPendingError(): HttpError {
  return new HttpError(
    409,
    'ACCOUNT_DELETION_PENDING',
    'A exclusão da sua conta ainda está sendo concluída. Tente de novo em alguns minutos.',
  );
}

/** Ação sensível (exclusão de conta) com login antigo: o cliente reautentica. */
export function recentLoginRequiredError(): HttpError {
  return new HttpError(
    401,
    'RECENT_LOGIN_REQUIRED',
    'Por segurança, confirme seu login de novo para excluir a conta.',
  );
}

/** Rate limit do bloco 6; o middleware também envia o `Retry-After`. */
export function rateLimitedError(retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    'RATE_LIMITED',
    'Muitas tentativas em pouco tempo. Aguarde um pouco e tente de novo.',
    { retryAfterSeconds },
  );
}

/** Plano Free sem telefone vinculado ao login (regra contra múltiplas contas). */
export function phoneNotVerifiedError(): HttpError {
  return new HttpError(
    403,
    'PHONE_NOT_VERIFIED',
    'Confirme seu celular por SMS para usar o plano Free.',
  );
}

/** Corpo da requisição fora do contrato. */
export function invalidRequestError(): HttpError {
  return new HttpError(400, 'INVALID_REQUEST', 'Dados inválidos. Confira e tente de novo.');
}

/** Mensagem acima de `MAX_MESSAGE_CHARS` ou corpo acima do limite do JSON. */
export function messageTooLongError(): HttpError {
  return new HttpError(
    413,
    'MESSAGE_TOO_LONG',
    `Sua mensagem passou de ${MAX_MESSAGE_CHARS.toLocaleString('pt-BR')} caracteres. Encurte e tente de novo.`,
  );
}

/** Imagem anexada fora dos formatos aceitos ou com bytes que não batem com o tipo (#83). */
export function invalidImageError(): HttpError {
  return new HttpError(
    422,
    'INVALID_IMAGE',
    'Formato de imagem não aceito. Use PNG, JPEG ou WebP.',
  );
}

/** Imagem acima de `MAX_IMAGE_BYTES` depois da recompressão no cliente (#83). */
export function imageTooLargeError(): HttpError {
  return new HttpError(
    413,
    'IMAGE_TOO_LARGE',
    'A imagem passa de 700 KB mesmo reduzida. Use uma imagem menor.',
  );
}

/** Imagem enviada a um modelo sem entrada de imagem no catálogo (#83). */
export function imageNotSupportedError(): HttpError {
  return new HttpError(
    422,
    'IMAGE_NOT_SUPPORTED',
    'O modelo escolhido não aceita imagens. Escolha um modelo com visão ou remova a imagem.',
  );
}

/** Contexto da conversa acima do limite efetivo: sugere novo chat (bloco 1). */
export function contextTooLongError(): HttpError {
  return new HttpError(
    400,
    'CONTEXT_TOO_LONG',
    'Esta conversa ficou longa demais para o modelo. Continue em um novo chat.',
  );
}

/** Modelo de uma faixa que o plano não libera (bloco 3). */
export function modelNotInPlanError(): HttpError {
  return new HttpError(403, 'MODEL_NOT_IN_PLAN', 'Este modelo não está disponível no seu plano.');
}

/** `plans/{planId}` ausente ou inválido: o chat falha fechado. */
export function planUnavailableError(): HttpError {
  return new HttpError(503, 'PLAN_UNAVAILABLE', 'Plano indisponível no momento.');
}

/** Modelo fora do catálogo, oculto ou que falhou na OpenRouter antes do stream. */
export function modelUnavailableError(): HttpError {
  return new HttpError(
    503,
    'MODEL_UNAVAILABLE',
    'Este modelo está indisponível no momento. Escolha outro modelo.',
  );
}

/** Moderação da OpenRouter ou do provedor (bloco 6). */
export function contentBlockedError(): HttpError {
  return new HttpError(
    422,
    'CONTENT_BLOCKED',
    'Sua mensagem foi bloqueada pela moderação do provedor. Reformule e tente de novo.',
  );
}

/** Falha que derruba o chat para todos (ex.: crédito da OpenRouter acabou). */
export function serviceUnavailableError(): HttpError {
  return new HttpError(
    503,
    'SERVICE_UNAVAILABLE',
    'O serviço de IA está indisponível no momento. Tente de novo em alguns minutos.',
  );
}

const PAUSE_MESSAGES: Record<ServicePause['scope'], string> = {
  free: 'O uso grátis do plano Free atingiu o limite de hoje e volta à meia-noite (horário de Brasília).',
  all: 'O javi-chat atingiu o limite de uso de hoje e volta a funcionar à meia-noite (horário de Brasília).',
};

/**
 * Limite global de gasto diário atingido (#132). `429`, como o limite diário da
 * verificação de segurança: a mensagem chega ao usuário e o `Retry-After` diz
 * quando volta. O valor gasto não sai daqui.
 */
export function servicePausedError(pause: ServicePause, retryAfterSeconds: number): HttpError {
  return new HttpError(429, 'SERVICE_PAUSED', PAUSE_MESSAGES[pause.scope], {
    ...pause,
    retryAfterSeconds,
  });
}

/**
 * Orçamento em voo da conta da OpenRouter cheio (#131): passageiro, some
 * quando as respostas em andamento terminam. Não é falta de crédito.
 */
export function serviceBusyError(): HttpError {
  return new HttpError(
    503,
    'SERVICE_BUSY',
    'Há muitos pedidos ao mesmo tempo agora. Espere alguns segundos e tente de novo.',
  );
}

/**
 * Imagem que a tela anunciou como grátis, com a grátis do Free parada (#132):
 * recusa em vez de cobrar o saldo pago. A pausa leva `paidBalance`, porque o
 * envio pago segue.
 */
export function freeImagePausedError(pause: ServicePause, retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    'SERVICE_PAUSED',
    'A imagem grátis do plano Free atingiu o limite de hoje e volta à meia-noite (horário de Brasília). Nada foi cobrado.',
    { ...pause, retryAfterSeconds },
  );
}

/**
 * Pedido ou resposta recusados pela verificação de segurança (#52, #57). A
 * mensagem é a recusa fixa (ou a de apoio, em suicídio); a categoria não vai
 * ao cliente.
 */
export function requestRefusedError(category: BlockCategory): HttpError {
  return new HttpError(422, 'REQUEST_REFUSED', refusalMessage(category));
}

/** Contador de recusas e falhas da verificação cheio (5 em 10 min ou 20 no dia). */
export function tooManyRefusalsError(retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    'TOO_MANY_REFUSALS',
    'Muitas mensagens recusadas em pouco tempo. Aguarde um pouco e tente de novo.',
    { retryAfterSeconds },
  );
}

/** Teto diário de verificação de segurança do usuário atingido; vira à meia-noite de Brasília. */
export function safetyDailyLimitError(retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    'SAFETY_DAILY_LIMIT',
    'Você atingiu o limite diário de verificações de segurança. Tente de novo amanhã.',
    { retryAfterSeconds },
  );
}

/**
 * Verificação exigida pelo gatilho indisponível (falha, timeout, resposta
 * inválida, configuração ausente ou teto global): falha fechada, sem gerar.
 */
export function safetyUnavailableError(): HttpError {
  return new HttpError(
    503,
    'SAFETY_UNAVAILABLE',
    'Não foi possível verificar esta mensagem agora. Tente de novo em alguns minutos.',
  );
}

/** Cobrança desligada (`BILLING_ENABLED`, #10). */
export function billingDisabledError(): HttpError {
  return new HttpError(503, 'BILLING_DISABLED', 'Pagamentos indisponíveis no momento.');
}

/** Webhook sem assinatura válida da Stripe. */
export function invalidSignatureError(): HttpError {
  return new HttpError(400, 'INVALID_SIGNATURE', 'Assinatura do evento inválida.');
}

/** Checkout de assinatura para quem já tem uma em vigor (#10). */
export function alreadySubscribedError(): HttpError {
  return new HttpError(
    409,
    'ALREADY_SUBSCRIBED',
    'Você já tem uma assinatura. Troque de plano em vez de assinar de novo.',
  );
}

/** Troca, cancelamento ou portal sem assinatura na Stripe (#10). */
export function noSubscriptionError(): HttpError {
  return new HttpError(409, 'NO_SUBSCRIPTION', 'Você não tem assinatura ativa.');
}

/** Troca de plano com cancelamento já pedido (#10). */
export function subscriptionCancelingError(): HttpError {
  return new HttpError(
    409,
    'SUBSCRIPTION_CANCELING',
    'Sua assinatura será cancelada na renovação. Retome a assinatura para trocar de plano.',
  );
}

/** Plano sem o preço da Stripe cadastrado (`plans/{planId}.stripePriceIds`). */
export function priceUnavailableError(): HttpError {
  return new HttpError(503, 'PRICE_UNAVAILABLE', 'Preço do plano indisponível.');
}

/** Rota da equipe sem o papel `support` ou `admin` (#10). */
export function forbiddenError(): HttpError {
  return new HttpError(403, 'FORBIDDEN', 'Acesso restrito à equipe do javi-chat.');
}

/** Rota só para o papel `admin` (#135); o suporte também é recusado. */
export function adminOnlyError(): HttpError {
  return new HttpError(403, 'FORBIDDEN', 'Acesso restrito a administradores do javi-chat.');
}

const SERVER_ERROR_MESSAGE = 'Serviço temporariamente indisponível. Tente novamente.';

/**
 * Último middleware do app: converte erros no corpo `{ code, message }`.
 * O Express só reconhece tratador de erro com quatro parâmetros.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler: ErrorRequestHandler = (caught: unknown, req, res, _next) => {
  // Corpo acima do limite do `express.json()` (body-parser).
  const error =
    caught instanceof Error && (caught as { type?: unknown }).type === 'entity.too.large'
      ? messageTooLongError()
      : caught;
  if (error instanceof HttpError) {
    if (error.status >= 500) {
      logger.error('api.server_error', { code: error.code, method: req.method, path: req.path });
      const body: ApiError = { code: error.code, message: SERVER_ERROR_MESSAGE };
      res.status(error.status).json(body);
      return;
    }
    const retryAfter = error.details['retryAfterSeconds'];
    if (error.status === 429 && typeof retryAfter === 'number' && !res.get('Retry-After')) {
      res.set('Retry-After', String(retryAfter));
    }
    res.status(error.status).json({ ...error.details, code: error.code, message: error.message });
    return;
  }
  logger.error('api.unexpected_error', { method: req.method, path: req.path });
  const body: ApiError = { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente novamente.' };
  res.status(500).json(body);
};

/** Recarga fora da faixa de R$ 10,00 a R$ 500,00 (#10). */
export function topUpAmountOutOfRangeError(): HttpError {
  return new HttpError(
    400,
    'TOP_UP_AMOUNT_OUT_OF_RANGE',
    'A recarga precisa ser de R$ 10,00 a R$ 500,00.',
  );
}

/** Cobrança da Stripe que não existe ou não é do usuário (#10). */
export function paymentNotFoundError(): HttpError {
  return new HttpError(404, 'PAYMENT_NOT_FOUND', 'Cobrança não encontrada para este usuário.');
}

/** Renovação da assinatura: o CDC só cobre a primeira cobrança e as recargas (#10). */
export function refundNotEligibleError(): HttpError {
  return new HttpError(
    409,
    'REFUND_NOT_ELIGIBLE',
    'Só a primeira cobrança da assinatura e as recargas podem ser reembolsadas.',
  );
}

/** Passaram os 7 dias corridos do pagamento (#10). */
export function refundWindowExpiredError(): HttpError {
  return new HttpError(
    409,
    'REFUND_WINDOW_EXPIRED',
    'O prazo de 7 dias para o reembolso desta cobrança já passou.',
  );
}

/** Cobrança já reembolsada ou contestada (#10). */
export function paymentAlreadyReversedError(): HttpError {
  return new HttpError(
    409,
    'PAYMENT_ALREADY_REVERSED',
    'Esta cobrança já foi reembolsada ou contestada.',
  );
}

/** Reembolso ou contestação antes do registro do pagamento: a Stripe reenvia (#10). */
export function paymentNotRecordedError(): HttpError {
  return new HttpError(503, 'PAYMENT_NOT_RECORDED', 'Pagamento ainda não registrado.');
}

/** Geração de imagem (#126) sem o modelo de imagem configurado ou com preço ausente. */
export function imageGenerationUnavailableError(): HttpError {
  return new HttpError(
    503,
    'IMAGE_GENERATION_UNAVAILABLE',
    'A geração de imagem está indisponível no momento. Tente de novo mais tarde.',
  );
}

/** Saldo livre não cobre a reserva de pior caso da imagem (#126); nada foi cobrado. */
export function insufficientImageBalanceError(
  topupAvailable: boolean,
  paidOnly: boolean,
): HttpError {
  return new HttpError(
    402,
    'INSUFFICIENT_BALANCE',
    paidOnly
      ? 'Seu saldo pago não cobre esta imagem. Recarregue para gerar.'
      : 'Saldo insuficiente para gerar uma imagem. Recarregue para gerar.',
    { alternativeModels: [], topupAvailable, ...(paidOnly ? { paidOnly } : {}) },
  );
}

/** Imagem gerada ausente ou de outra conta (#126). */
export function imageNotFoundError(): HttpError {
  return new HttpError(404, 'IMAGE_NOT_FOUND', 'Imagem não encontrada.');
}

/**
 * A geração terminou sem imagem entregue (bloqueio do provedor, resposta sem
 * imagem ou fora do formato, #126). Vai no evento `error` do SSE; o consumo é
 * estornado e a cota do Free não é gasta.
 */
export function imageNotGeneratedError(): HttpError {
  return new HttpError(
    422,
    'IMAGE_NOT_GENERATED',
    'Não foi possível gerar esta imagem. Tente descrever de outro jeito. Nada foi cobrado.',
  );
}

/** A geração passou do prazo (#126): a OpenRouter não cobra geração cancelada. */
export function imageGenerationTimeoutError(): HttpError {
  return new HttpError(
    504,
    'IMAGE_GENERATION_TIMEOUT',
    'A geração da imagem demorou demais. Nada foi cobrado. Tente de novo.',
  );
}
