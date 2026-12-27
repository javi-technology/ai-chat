import type { RequestHandler, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  estimateContextTokens,
  estimateImageTokens,
  MAX_IMAGES_PER_MESSAGE,
  MAX_MESSAGE_CHARS,
  sendMessageRequestSchema,
  withImageMarkers,
  type ModelFallback,
  type SendMessageRequest,
  type StreamEvent,
} from '@ai-chat/shared';
import { readPlanAssignment } from '../abuse/rate-limit-config';
import { currentUser } from '../auth/authenticate';
import { markPendingCost, recordGenerationId, releaseReservation } from '../billing/reconciliation';
import { reserve } from '../billing/reservation';
import { settle } from '../billing/settlement';
import { worstCaseNanoUsd } from '../billing/worst-case';
import {
  acceptsImages,
  listModels,
  modelPrice,
  readModel,
  readPlan,
  type CatalogEntry,
  type Plan,
} from '../catalog/catalog';
import { errorLogFields } from '../error-log';
import {
  contextTooLongError,
  HttpError,
  imageNotSupportedError,
  invalidRequestError,
  messageTooLongError,
  modelNotInPlanError,
  modelUnavailableError,
} from '../errors';
import {
  chatCompletionBody,
  logUpstreamError,
  openChatStream,
  readChatStream,
  type ChatMessage,
  type ChatUsage,
} from '../openrouter/chat';
import { allowsReasoning, type Tier } from '../openrouter/provider';
import { isServedBy } from '../openrouter/served-model';
import { checkInputUnitLimit } from '../safety/context-limit';
import { inspectInput, inspectOutput, type SafetyDeps } from '../safety/guard';
import { GENERATOR_POLICY } from '../safety/policy';
import { readPendingIntent } from './image-intents';
import { requireServiceOpen } from './service-gate';
import { effectiveContextTokens } from './catalog-response';
import {
  appendUserMessage,
  listMessages,
  requireOwnConversation,
  requireRetryable,
  requireUnsentMessage,
  saveAssistantMessage,
  type MessageSlots,
  type NewAttachment,
  type StoredMessage,
} from './conversations';
import { validateImage, type ValidatedImage } from './images';
import {
  activeModelIds,
  effectivePlan,
  resolveActiveModels,
  type ActiveModels,
} from './active-models';
import { ensureAllowance, ensureFreeQuota } from './allowance';
import { fallbackCandidates } from './fallback-models';

export interface SendMessageDeps extends SafetyDeps {
  db: Firestore;
  now: () => Date;
  openrouterApiKey: () => string;
  openrouterFetch?: typeof fetch;
  /** Intervalo do comentário SSE de keep-alive durante silêncio (ADR: 15 s). */
  heartbeatMs?: number;
  /** `BILLING_ENABLED` (#10): com a recarga à venda, o `402` avisa. */
  billingEnabled?: () => boolean;
}

/**
 * Comportamento acima do limite de contexto (bloco 1): recusa e sugere novo
 * chat, sem truncar nem resumir.
 */
export function checkContextLimit(contextTokens: number, limit: number): void {
  if (contextTokens > limit) throw contextTooLongError();
}

interface ParsedBody extends SendMessageRequest {
  /** Imagens já conferidas (formato e tamanho), prontas para gravar. */
  attachments: NewAttachment[];
}

/**
 * Corpo do envio. Formato e tamanho da imagem são conferidos antes do schema,
 * para o erro específico em pt-BR (#83).
 */
function parseBody(body: unknown): ParsedBody {
  const raw = body as { content?: unknown; images?: unknown } | null;
  const content = raw?.content;
  if (typeof content === 'string' && content.trim().length > MAX_MESSAGE_CHARS) {
    throw messageTooLongError();
  }
  // Quantidade antes de decodificar qualquer imagem.
  const rawImages: unknown[] = Array.isArray(raw?.images) ? (raw.images as unknown[]) : [];
  if (rawImages.length > MAX_IMAGES_PER_MESSAGE) throw invalidRequestError();
  const validated = new Map<string, ValidatedImage>();
  for (const image of rawImages) {
    const dataUrl = (image as { dataUrl?: unknown } | null)?.dataUrl;
    if (typeof dataUrl === 'string') validated.set(dataUrl, validateImage(dataUrl));
  }
  const parsed = sendMessageRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequestError();
  const attachments = (parsed.data.images ?? []).map(({ dataUrl, width, height }) => {
    const image = validated.get(dataUrl);
    // O schema só aceita o que passou pelo laço acima.
    if (!image) throw invalidRequestError();
    return { dataUrl, mimeType: image.mimeType, width, height };
  });
  return { ...parsed.data, attachments };
}

type ContextMessage = ChatMessage & { role: 'user' | 'assistant' };

/**
 * Contexto que vai ao modelo: só a mensagem atual leva a imagem (decisão do
 * dono, #105, que mudou a #83). Cada anexo do histórico vira o marcador
 * `[imagem]` no texto, com ou sem visão, e nem é lido do Firestore.
 */
async function buildContext(
  db: Firestore,
  conversationId: string | null,
  current: { content: string; images: readonly string[] },
  /** Descrição reaproveitada (#152): sai do histórico, porque é a mensagem atual. */
  reusedPosition: number | null = null,
): Promise<ContextMessage[]> {
  const history = (conversationId === null ? [] : await listMessages(db, conversationId)).filter(
    (message) => message.position !== reusedPosition,
  );
  return [
    ...history
      .map(({ role, content, attachments = [] }) => ({
        role,
        content: withImageMarkers(content, attachments.length),
      }))
      .filter((message) => message.content !== ''),
    current.images.length === 0
      ? { role: 'user', content: current.content }
      : { role: 'user', content: current.content, images: current.images },
  ];
}

/** O que o classificador vê: só texto, com o marcador no lugar de cada imagem. */
function safetyTurns(context: readonly ContextMessage[]) {
  return context.map(({ role, content, images = [] }) => ({
    role,
    content: withImageMarkers(content, images.length),
  }));
}

/** Modelos liberados (do plano e dos inferiores, #102) que caberiam no saldo, para a sugestão do `402`. */
async function alternativesFor(
  db: Firestore,
  plan: Plan,
  active: ActiveModels,
  inputTokens: number,
  images: number,
) {
  const ids = activeModelIds(active);
  const models = await listModels(db);
  return models
    .filter((model) => ids.includes(model.id))
    .filter((model) => images === 0 || acceptsImages(model))
    .map((model) => ({
      modelId: model.id,
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: plan.maxTokens,
        models: [modelPrice(model)],
        images,
      }),
    }));
}

function writeEvent(res: Response, event: StreamEvent): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

interface StreamOutcome {
  text: string;
  generationId: string | null;
  servedModel: string | null;
  finishReason: string | null;
  usage: ChatUsage | null;
  /** Do `usage` bruto, independente do custo; `null` sem dado. */
  reasoningTokens: number | null;
  failed: boolean;
  aborted: boolean;
}

/**
 * Raciocínio em Básico ou Padrão, apesar do `reasoning: { enabled: false }`:
 * o provedor ignorou o desligamento. Só avisa; a cobrança segue o consumo
 * real (bloco 1).
 */
function warnReasoningInLowTier(
  requestId: string,
  model: { openrouterId: string; tier: Tier },
  outcome: StreamOutcome,
): void {
  const { reasoningTokens } = outcome;
  if (reasoningTokens === null || reasoningTokens === 0 || allowsReasoning(model.tier)) return;
  logger.warn('openrouter.reasoning_in_low_tier', {
    requestId,
    model: model.openrouterId,
    servedModel: outcome.servedModel,
    tier: model.tier,
    reasoningTokens,
  });
}

/**
 * Troca de modelo a avisar (#131), pela marca em que cada um aparece no
 * seletor. `null` quando respondeu o pedido ou quando não dá para afirmar a
 * troca: sem o modelo na resposta, ou com um que não foi mandado (só log).
 */
function detectFallback(
  requestId: string,
  model: CatalogEntry,
  fallbacks: readonly CatalogEntry[],
  active: ActiveModels,
  servedModel: string | null,
): ModelFallback | null {
  if (fallbacks.length === 0 || servedModel === null) return null;
  if (isServedBy(servedModel, model.openrouterId)) return null;
  const served = fallbacks.find((entry) => isServedBy(servedModel, entry.openrouterId));
  if (!served) {
    logger.warn('openrouter.served_model_unrecognized', {
      requestId,
      model: model.openrouterId,
      servedModel,
    });
    return null;
  }
  logger.info('openrouter.fallback_used', {
    requestId,
    model: model.openrouterId,
    servedModel: served.openrouterId,
  });
  const brandOf = (id: string) => active.models.find((item) => item.id === id)?.brand;
  const brands = { requested: brandOf(model.id), served: brandOf(served.id) };
  // Os dois saíram de `active.models`; a checagem é só para o tipo.
  return brands.requested && brands.served
    ? { requested: brands.requested, served: brands.served }
    : null;
}

/**
 * Fecha o custo da mensagem depois do stream. Com `usage`, acerta na hora;
 * sem ele (abort, erro, stream sem usage), deixa `pending_cost` com o
 * `generationId` para a reconciliação. Sem `generationId` não há o que
 * consultar: libera, com aviso. Ausência de custo nunca vira cobrança zero.
 */
async function closeCost(
  db: Firestore,
  key: { uid: string; requestId: string },
  outcome: StreamOutcome,
  now: Date,
): Promise<void> {
  const deliveredText = outcome.text !== '';
  if (outcome.usage && !outcome.aborted) {
    try {
      await settle(db, {
        ...key,
        ...outcome.usage,
        model: outcome.servedModel ?? 'unknown',
        finishReason: outcome.finishReason,
        deliveredText,
        now,
      });
      return;
    } catch (error) {
      logger.error('chat.settle_failed', {
        requestId: key.requestId,
        ...errorLogFields(error),
      });
    }
  }
  if (outcome.generationId) {
    await markPendingCost(db, { ...key, generationId: outcome.generationId, deliveredText });
    return;
  }
  logger.warn('chat.released_without_generation', { requestId: key.requestId });
  await releaseReservation(db, { ...key, now });
}

/**
 * `POST /conversations/:id/messages`: verifica a entrada (#57), reserva o
 * pior caso, chama a OpenRouter com a política no prompt de sistema, retém a
 * resposta inteira, verifica a saída e só então a entrega em SSE (`start`,
 * um `delta` com a resposta inteira e `done`; ou `error`). Erro antes do
 * stream libera a reserva e responde JSON; o fechamento da conexão pelo
 * cliente aborta a OpenRouter e a classificação em andamento.
 */
export function sendMessage({
  db,
  now,
  openrouterApiKey,
  openrouterFetch,
  heartbeatMs = 15_000,
  billingEnabled = () => false,
  ...safety
}: SendMessageDeps): RequestHandler {
  const safetyDeps: SafetyDeps = { db, now, ...safety };
  return async (req, res) => {
    // Escuta o fechamento desde o início: o cliente pode desconectar ou
    // cancelar ainda durante a reserva (fechou antes de terminarmos).
    const upstream = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) upstream.abort();
    });
    // Função, não leitura direta: o abort chega a qualquer momento, e o
    // TypeScript estreitaria `aborted` para sempre falso depois do 1º teste.
    const clientGone = () => upstream.signal.aborted;
    const { uid } = currentUser(res);
    // Sem `:id` (`POST /messages`), é um chat novo: a conversa só nasce na
    // transação que grava a mensagem do usuário, depois de todas as checagens.
    const param: unknown = req.params['id'];
    const conversationId = typeof param === 'string' ? param : null;
    const parsed = parseBody(req.body);
    if (conversationId !== null) await requireOwnConversation(db, uid, conversationId);
    // "Responder em texto" no cartão (#152): o texto e a imagem são os do cartão.
    const intent =
      parsed.intentId === undefined ? undefined : { id: parsed.intentId, choice: 'text' as const };
    const body = intent
      ? {
          ...parsed,
          attachments: (await readPendingIntent(db, conversationId, intent.id, parsed.content))
            .images,
        }
      : parsed;
    // "Responder em texto" depois da falha da imagem (#152): a descrição gravada
    // é a pergunta; sem imagem, e sem outra mensagem no histórico.
    if (parsed.retryOf !== undefined && (intent || parsed.attachments.length > 0)) {
      throw invalidRequestError();
    }
    const reusedPosition =
      parsed.retryOf === undefined
        ? null
        : await requireRetryable(db, conversationId, parsed.retryOf, parsed.content);
    // Reenvio de mensagem já gravada (#123): antes de franquia, saldo,
    // verificação e reserva, para não cobrar nem chamar nada de novo.
    if (reusedPosition === null) {
      await requireUnsentMessage(db, uid, conversationId, body.idempotencyKey);
    }

    const { planId, source } = await readPlanAssignment(db, uid);
    // Mesmo instante no limite do dia (#132), na franquia (baixa dos vencidos,
    // #91) e no gatilho (#92).
    const at = now();
    const plan = await readPlan(db, planId);
    // Limite global de gasto do dia (#132): antes de franquia, cota e reserva.
    const { paidOnly, pause } = await requireServiceOpen(db, { uid, planId, plan, now: at });
    const model: CatalogEntry = await readModel(db, body.modelId);
    await ensureAllowance(db, uid, planId, plan, at, source);
    // Só os modelos liberados (#102): os do plano e dos inferiores ou, para o
    // assinante que zerou, os do Free. Depois da franquia, que pode trazer saldo novo, e
    // antes de ler histórico e anexos ou conferir imagem e contexto.
    const active = await resolveActiveModels(db, { uid, planId, plan, now: at });
    if (!activeModelIds(active).includes(model.id)) throw modelNotInPlanError();
    // Na cota diária valem os limites do Free; fora dela, os do plano (#102).
    const limits = effectivePlan(plan, active);
    if (body.attachments.length > 0 && !acceptsImages(model)) throw imageNotSupportedError();

    const context = await buildContext(
      db,
      conversationId,
      { content: body.content, images: body.attachments.map((image) => image.dataUrl) },
      reusedPosition,
    );
    // Só a imagem da mensagem atual vai ao modelo e é contada (#105).
    const images = body.attachments.length;
    const turns = safetyTurns(context);
    // Decisão do dono (#57): a política de sistema vai ao gerador e conta no
    // limite de contexto, mas o custo dela é do produto, fora da reserva e do
    // débito do usuário. Cada imagem entra com o teto estimado de tokens (#83).
    const inputTokens =
      estimateContextTokens(context.map((message) => message.content)) +
      estimateImageTokens(images);
    const policyTokens = estimateContextTokens([GENERATOR_POLICY]);
    checkContextLimit(inputTokens + policyTokens, effectiveContextTokens(limits, model));
    // Limite de 32 mil tokens da unidade avaliada, para toda mensagem (#57); a
    // imagem não vai ao classificador, só o marcador.
    checkInputUnitLimit(turns, limits.maxTokens);

    const freeQuota = await ensureFreeQuota(db, {
      uid,
      plan,
      active,
      inputTokens,
      images,
      now: now(),
    });
    // Com imagem na mensagem atual, a resposta é sempre classificada (decisão
    // do dono, #83): o conteúdo da imagem não passa pela verificação de entrada.
    const stageRequest = {
      uid,
      planId,
      requestId: body.requestId,
      turns,
      alwaysClassifyOutput: images > 0,
    };
    // Entrada verificada antes de reservar ou gerar: recusa e falha não
    // reservam nem debitam a geração.
    const input = await inspectInput(safetyDeps, { ...stageRequest, signal: upstream.signal });
    if (input === 'aborted' || clientGone()) return;

    // Modelos reserva (#131): a reserva escolhe os que cabem no saldo.
    const candidates = fallbackCandidates({
      model,
      models: await listModels(db),
      allowedIds: activeModelIds(active),
      inputTokens,
      contextTokens: inputTokens + policyTokens,
      maxTokens: limits.maxTokens,
      images,
    });
    /** Pior caso cobrado do usuário e parte absorvida, no preço do modelo. */
    const costsOf = (entry: CatalogEntry) => ({
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: limits.maxTokens,
        models: [modelPrice(entry)],
        images,
      }),
      absorbedNanoUsd: worstCaseNanoUsd({
        inputTokens: policyTokens,
        maxTokens: 0,
        models: [modelPrice(entry)],
      }),
    });

    const key = { uid, requestId: body.requestId };
    const reservation = await reserve(db, {
      ...(freeQuota ? { freeQuota } : {}),
      paidOnly,
      ...key,
      planId,
      ...costsOf(model),
      fallbacks: candidates.map((entry) => ({ model: entry.openrouterId, ...costsOf(entry) })),
      alternatives: () => alternativesFor(db, limits, active, inputTokens, images),
      topupAvailable: billingEnabled(),
      now: now(),
    });
    const reserved = new Set(reservation.fallbacks?.map((item) => item.model));
    const fallbacks = candidates.filter((entry) => reserved.has(entry.openrouterId));
    // Ninguém mais ouve: devolve o bloqueio sem gerar custo na OpenRouter.
    if (clientGone()) {
      await releaseReservation(db, { ...key, now: now() });
      return;
    }

    const open = () =>
      openChatStream(
        chatCompletionBody({
          model: model.openrouterId,
          fallbacks: fallbacks.map((entry) => entry.openrouterId),
          tier: model.tier,
          maxTokens: limits.maxTokens,
          messages: [{ role: 'system', content: GENERATOR_POLICY }, ...context],
        }),
        {
          apiKey: openrouterApiKey(),
          requestId: body.requestId,
          signal: upstream.signal,
          ...(openrouterFetch ? { fetch: openrouterFetch } : {}),
        },
      );
    const append = () =>
      appendUserMessage(
        db,
        uid,
        conversationId,
        {
          content: body.content,
          requestId: body.requestId,
          modelId: model.id,
          images: body.attachments,
          ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey }),
          ...(intent ? { intent } : {}),
          ...(parsed.retryOf === undefined ? {} : { reuse: parsed.retryOf }),
        },
        now(),
      );
    // Escolha do cartão e nova tentativa (#152): a transação que toma a
    // escolha vem antes do stream pago, e a perdedora de uma corrida sai sem
    // chamar a OpenRouter. A falha ao abrir vira a resposta com erro.
    const exclusive = intent !== undefined || parsed.retryOf !== undefined;
    let stream: ReadableStream<Uint8Array> | null = null;
    let openError: unknown = null;
    let slots: MessageSlots;
    try {
      if (exclusive) {
        slots = await append();
        stream = await open().catch((error: unknown) => {
          openError = error;
          return null;
        });
      } else {
        stream = await open();
        slots = await append();
      }
    } catch (error) {
      const wasGone = clientGone();
      upstream.abort();
      // Com o stream já aberto, a OpenRouter pode ter começado a cobrar: o
      // pior caso fica no gasto do dia (#132), sem cobrar o usuário.
      await releaseReservation(db, { ...key, unknownCost: stream !== null, now: now() });
      if (wasGone) return;
      if (error instanceof HttpError) throw error;
      logger.error('chat.open_failed', { requestId: key.requestId, ...errorLogFields(error) });
      throw modelUnavailableError();
    }

    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    writeEvent(res, {
      type: 'start',
      conversationId: slots.conversationId,
      userMessageId: slots.userMessageId,
      assistantMessageId: slots.assistantMessageId,
      ...(pause ? { pause } : {}),
    });
    // Mantém a conexão viva durante a geração retida e a verificação da saída.
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), heartbeatMs);
    res.on('close', () => {
      clearInterval(heartbeat);
    });

    const outcome: StreamOutcome = {
      text: '',
      generationId: null,
      servedModel: null,
      finishReason: null,
      usage: null,
      reasoningTokens: null,
      failed: false,
      aborted: false,
    };
    // A gravação do generationId corre em paralelo ao stream, para não atrasar
    // o primeiro token; o custo só fecha depois dela. Falhar aqui não derruba a
    // resposta: sem o id na reserva, o fechamento ainda tem o `outcome`.
    let generationRecorded: Promise<void> = Promise.resolve();
    if (stream === null) {
      if (clientGone()) outcome.aborted = true;
      else {
        outcome.failed = true;
        if (!(openError instanceof HttpError)) {
          logger.error('chat.open_failed', {
            requestId: key.requestId,
            ...errorLogFields(openError),
          });
        }
      }
    }
    try {
      for await (const chunk of stream === null ? [] : readChatStream(stream)) {
        const firstGenerationId = outcome.generationId === null ? chunk.generationId : null;
        outcome.servedModel = chunk.model ?? outcome.servedModel;
        outcome.finishReason = chunk.finishReason ?? outcome.finishReason;
        outcome.usage = chunk.usage ?? outcome.usage;
        outcome.reasoningTokens = chunk.reasoningTokens ?? outcome.reasoningTokens;
        if (chunk.error) {
          outcome.failed = true;
          logUpstreamError(
            {
              requestId: key.requestId,
              phase: 'stream',
              status: 200,
              model: model.openrouterId,
            },
            chunk.error,
          );
        }
        // Retida: nada vai ao cliente antes da verificação da resposta inteira.
        outcome.text += chunk.text;
        if (firstGenerationId !== null) {
          outcome.generationId = firstGenerationId;
          generationRecorded = recordGenerationId(db, {
            ...key,
            generationId: firstGenerationId,
          }).catch((error: unknown) => {
            logger.error('chat.generation_id_not_recorded', {
              requestId: key.requestId,
              ...errorLogFields(error),
            });
          });
        }
      }
    } catch (error) {
      if (clientGone()) outcome.aborted = true;
      else {
        outcome.failed = true;
        logger.error('chat.stream_failed', {
          requestId: key.requestId,
          ...errorLogFields(error),
        });
        // O stream quebrou do nosso lado: não deixa a OpenRouter seguir gerando.
        upstream.abort();
      }
    }

    // Dinheiro primeiro: se a verificação ou a gravação da resposta falhar, o
    // custo já está acertado (ou pendente com o generationId), nunca liberado
    // de graça.
    await generationRecorded;
    warnReasoningInLowTier(key.requestId, model, outcome);
    await closeCost(db, key, outcome, now());

    const decision =
      outcome.aborted || outcome.failed
        ? null
        : await inspectOutput(
            safetyDeps,
            { ...stageRequest, signal: upstream.signal },
            outcome.text,
          );
    const aborted = outcome.aborted || decision?.kind === 'aborted';
    const deliver = decision?.kind === 'deliver';
    const fallback = detectFallback(key.requestId, model, fallbacks, active, outcome.servedModel);
    // O aviso acompanha uma resposta entregue; retida ou vazia, não há o que avisar.
    const notice = deliver && outcome.text !== '' && fallback ? { fallback } : {};
    const status: StoredMessage['status'] = aborted
      ? 'interrupted'
      : deliver
        ? 'complete'
        : 'error';
    let saved = true;
    try {
      // Só a resposta aprovada entra no histórico; retida ou interrompida, nada.
      await saveAssistantMessage(
        db,
        slots.conversationId,
        slots,
        {
          content: deliver ? outcome.text : '',
          status,
          requestId: body.requestId,
          modelId: model.id,
          servedModel: outcome.servedModel,
          ...notice,
        },
        now(),
      );
    } catch (error) {
      saved = false;
      logger.error('chat.assistant_message_not_saved', {
        requestId: body.requestId,
        ...errorLogFields(error),
      });
    }
    clearInterval(heartbeat);
    if (aborted) return;

    if (!saved) {
      writeEvent(res, {
        type: 'error',
        code: 'MESSAGE_NOT_SAVED',
        message: 'A resposta não pôde ser salva no histórico. Tente de novo.',
      });
    } else if (decision?.kind === 'withhold') {
      const { code, message } = decision.error;
      writeEvent(res, { type: 'error', code, message });
    } else if (!deliver) {
      // A recusa ao abrir (ex.: `503 SERVICE_BUSY`) segue com o código dela.
      const { code, message } =
        openError instanceof HttpError ? openError : modelUnavailableError();
      writeEvent(res, { type: 'error', code, message });
    } else {
      if (outcome.text !== '') writeEvent(res, { type: 'delta', text: outcome.text });
      writeEvent(res, {
        type: 'done',
        emptyResponse: outcome.finishReason === 'length' && outcome.text === '',
        ...notice,
      });
    }
    res.end();
  };
}
