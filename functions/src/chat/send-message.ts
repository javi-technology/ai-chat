import type { RequestHandler, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  estimateContextTokens,
  MAX_MESSAGE_CHARS,
  sendMessageRequestSchema,
  type SendMessageRequest,
  type StreamEvent,
} from '@ai-chat/shared';
import { readPlanId } from '../abuse/rate-limit-config';
import { currentUser } from '../auth/authenticate';
import { markPendingCost, recordGenerationId, releaseReservation } from '../billing/reconciliation';
import { reserve } from '../billing/reservation';
import { settle } from '../billing/settlement';
import { worstCaseNanoUsd } from '../billing/worst-case';
import {
  listModels,
  modelPrice,
  readModel,
  readPlan,
  type CatalogEntry,
  type Plan,
} from '../catalog/catalog';
import {
  contextTooLongError,
  HttpError,
  invalidRequestError,
  messageTooLongError,
  modelNotInPlanError,
  modelUnavailableError,
  requestRefusedError,
  serviceUnavailableError,
} from '../errors';
import {
  chatCompletionBody,
  openChatStream,
  readChatStream,
  type ChatMessage,
  type ChatUsage,
} from '../openrouter/chat';
import { allowsReasoning, type Tier } from '../openrouter/provider';
import { OutputGuard } from '../safety/output-guard';
import { inspectContext, refusalMessage, type BlockCategory } from '../safety/policy';
import { effectiveContextTokens } from './catalog-response';
import {
  appendUserMessage,
  listMessages,
  requireOwnConversation,
  saveAssistantMessage,
  type MessageSlots,
  type StoredMessage,
} from './conversations';
import { ensureAllowance, ensureFreeQuota } from './allowance';

export interface SendMessageDeps {
  db: Firestore;
  now: () => Date;
  openrouterApiKey: () => string;
  openrouterFetch?: typeof fetch;
  /** Valores da implantação que o chat nunca reproduz nem confirma (issue #52). */
  protectedValues?: () => readonly string[];
  /** Intervalo do comentário SSE de keep-alive durante silêncio (ADR: 15 s). */
  heartbeatMs?: number;
}

/**
 * Comportamento acima do limite de contexto (bloco 1): recusa e sugere novo
 * chat, sem truncar nem resumir.
 */
export function checkContextLimit(contextTokens: number, limit: number): void {
  if (contextTokens > limit) throw contextTooLongError();
}

function parseBody(body: unknown): SendMessageRequest {
  const content = (body as { content?: unknown } | null)?.content;
  if (typeof content === 'string' && content.trim().length > MAX_MESSAGE_CHARS) {
    throw messageTooLongError();
  }
  const parsed = sendMessageRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequestError();
  return parsed.data;
}

function toContext(history: readonly StoredMessage[], content: string): ChatMessage[] {
  return [
    ...history
      .filter((message) => message.content !== '')
      .map(({ role, content: text }) => ({ role, content: text })),
    { role: 'user', content },
  ];
}

/** Modelos do plano que caberiam no saldo, para a sugestão do `402`. */
async function alternativesFor(db: Firestore, plan: Plan, inputTokens: number) {
  const models = await listModels(db);
  return models
    .filter((model) => plan.tiers.includes(model.tier))
    .map((model) => ({
      modelId: model.id,
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: plan.maxTokens,
        models: [modelPrice(model)],
      }),
    }));
}

/**
 * Bloqueio preventivo do contexto inteiro (pedido, histórico e turnos juntos)
 * antes de reserva, gravação ou OpenRouter. Falha da proteção fecha o envio
 * com erro genérico. O log leva só a categoria, nunca o texto.
 */
function inspectRequest(
  requestId: string,
  context: readonly ChatMessage[],
  protectedValues: () => readonly string[],
): readonly string[] {
  let values: readonly string[];
  let category: BlockCategory | null;
  try {
    values = protectedValues();
    category = inspectContext(context, values);
  } catch {
    logger.error('safety.inspection_failed', { requestId });
    throw serviceUnavailableError();
  }
  if (category) {
    logger.info('safety.request_refused', { requestId, stage: 'input', category });
    throw requestRefusedError(category);
  }
  return values;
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
  /** Categoria que bloqueou a resposta na saída; `null` se liberada. */
  refused: BlockCategory | null;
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
 * Fecha o custo da mensagem depois do stream. Com `usage`, acerta na hora;
 * sem ele (abort, erro, stream sem usage), deixa `pending_cost` com o
 * `generationId` para a reconciliação. Sem `generationId` não há o que
 * consultar: libera, com aviso. Ausência de custo nunca vira cobrança zero.
 */
async function closeCost(
  db: Firestore,
  key: { uid: string; requestId: string },
  outcome: StreamOutcome,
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
      });
      return;
    } catch {
      logger.error('chat.settle_failed', { requestId: key.requestId });
    }
  }
  if (outcome.generationId) {
    await markPendingCost(db, { ...key, generationId: outcome.generationId, deliveredText });
    return;
  }
  logger.warn('chat.released_without_generation', { requestId: key.requestId });
  await releaseReservation(db, key);
}

/**
 * `POST /conversations/:id/messages`: reserva o pior caso, chama a
 * OpenRouter e repassa a resposta em SSE (`start`, `delta`, `done`,
 * `error`). Erro antes do stream libera a reserva e responde JSON; o
 * fechamento da conexão pelo cliente aborta a OpenRouter.
 */
export function sendMessage({
  db,
  now,
  openrouterApiKey,
  openrouterFetch,
  protectedValues = () => [],
  heartbeatMs = 15_000,
}: SendMessageDeps): RequestHandler {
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
    const body = parseBody(req.body);
    if (conversationId !== null) await requireOwnConversation(db, uid, conversationId);

    const planId = await readPlanId(db, uid);
    const plan = await readPlan(db, planId);
    const model: CatalogEntry = await readModel(db, body.modelId);
    if (!plan.tiers.includes(model.tier)) throw modelNotInPlanError();

    const history = conversationId === null ? [] : await listMessages(db, conversationId);
    const context = toContext(history, body.content);
    const values = inspectRequest(body.requestId, context, protectedValues);
    const inputTokens = estimateContextTokens(context.map((message) => message.content));
    checkContextLimit(inputTokens, effectiveContextTokens(plan, model));

    await ensureAllowance(db, uid, planId, plan, now());
    const freeQuota = await ensureFreeQuota(db, {
      uid,
      planId,
      plan,
      model,
      inputTokens,
      now: now(),
    });
    const key = { uid, requestId: body.requestId };
    await reserve(db, {
      ...(freeQuota ? { freeQuota } : {}),
      ...key,
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: plan.maxTokens,
        models: [modelPrice(model)],
      }),
      alternatives: () => alternativesFor(db, plan, inputTokens),
      now: now(),
    });
    // Ninguém mais ouve: devolve o bloqueio sem gerar custo na OpenRouter.
    if (clientGone()) {
      await releaseReservation(db, key);
      return;
    }

    let stream: ReadableStream<Uint8Array>;
    let slots: MessageSlots;
    try {
      stream = await openChatStream(
        chatCompletionBody({
          model: model.openrouterId,
          tier: model.tier,
          maxTokens: plan.maxTokens,
          messages: context,
        }),
        {
          apiKey: openrouterApiKey(),
          signal: upstream.signal,
          ...(openrouterFetch ? { fetch: openrouterFetch } : {}),
        },
      );
      slots = await appendUserMessage(
        db,
        uid,
        conversationId,
        { content: body.content, requestId: body.requestId, modelId: model.id },
        now(),
      );
    } catch (error) {
      const wasGone = clientGone();
      upstream.abort();
      await releaseReservation(db, key);
      if (wasGone) return;
      if (error instanceof HttpError) throw error;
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
    });
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), heartbeatMs);

    const outcome: StreamOutcome = {
      text: '',
      generationId: null,
      servedModel: null,
      finishReason: null,
      usage: null,
      refused: null,
      reasoningTokens: null,
      failed: false,
      aborted: false,
    };
    // A gravação do generationId corre em paralelo ao stream, para não atrasar
    // o primeiro token; o custo só fecha depois dela. Falhar aqui não derruba a
    // resposta: sem o id na reserva, o fechamento ainda tem o `outcome`.
    let generationRecorded: Promise<void> = Promise.resolve();
    // Cada trecho só chega ao usuário depois de verificado (issue #52).
    const guard = new OutputGuard({ protectedValues: values });
    try {
      for await (const chunk of readChatStream(stream)) {
        const firstGenerationId = outcome.generationId === null ? chunk.generationId : null;
        outcome.servedModel = chunk.model ?? outcome.servedModel;
        outcome.finishReason = chunk.finishReason ?? outcome.finishReason;
        outcome.usage = chunk.usage ?? outcome.usage;
        outcome.reasoningTokens = chunk.reasoningTokens ?? outcome.reasoningTokens;
        if (chunk.error) outcome.failed = true;
        if (firstGenerationId !== null) {
          outcome.generationId = firstGenerationId;
          generationRecorded = recordGenerationId(db, {
            ...key,
            generationId: firstGenerationId,
          }).catch(() => {
            logger.error('chat.generation_id_not_recorded', { requestId: key.requestId });
          });
        }
        if (chunk.text !== '') {
          outcome.text += chunk.text;
          const step = guard.push(chunk.text);
          if ('blocked' in step) {
            outcome.refused = step.blocked;
            break;
          }
          if (step.release !== '') writeEvent(res, { type: 'delta', text: step.release });
        }
      }
    } catch {
      if (clientGone()) outcome.aborted = true;
      else {
        outcome.failed = true;
        // O stream quebrou do nosso lado: não deixa a OpenRouter seguir gerando.
        upstream.abort();
      }
    } finally {
      clearInterval(heartbeat);
    }
    if (outcome.refused) {
      // Sair do laço já cancela o corpo; o abort garante que a geração pare.
      upstream.abort();
    } else {
      // O fim retido é verificado mesmo no abort: a parcial vai para o histórico.
      const step = guard.finish();
      if ('blocked' in step) outcome.refused = step.blocked;
      else if (step.release !== '' && !outcome.aborted) {
        writeEvent(res, { type: 'delta', text: step.release });
      }
    }
    if (outcome.refused) {
      logger.info('safety.request_refused', {
        requestId: key.requestId,
        stage: 'output',
        category: outcome.refused,
      });
    }

    const status: StoredMessage['status'] = outcome.aborted
      ? 'interrupted'
      : outcome.failed || outcome.refused
        ? 'error'
        : 'complete';
    // Dinheiro primeiro: se a gravação da resposta falhar, o custo já está
    // acertado (ou pendente com o generationId), nunca liberado de graça.
    await generationRecorded;
    warnReasoningInLowTier(key.requestId, model, outcome);
    await closeCost(db, key, outcome);
    let saved = true;
    try {
      await saveAssistantMessage(
        db,
        slots.conversationId,
        slots,
        {
          // Resposta contida não vai para o histórico nem volta ao contexto.
          content: outcome.refused ? '' : outcome.text,
          status,
          requestId: body.requestId,
          modelId: model.id,
          servedModel: outcome.servedModel,
        },
        now(),
      );
    } catch {
      saved = false;
      logger.error('chat.assistant_message_not_saved', { requestId: body.requestId });
    }
    if (outcome.aborted) return;

    if (outcome.refused) {
      writeEvent(res, {
        type: 'error',
        code: 'REQUEST_REFUSED',
        message: refusalMessage(outcome.refused),
      });
    } else if (!saved) {
      writeEvent(res, {
        type: 'error',
        code: 'MESSAGE_NOT_SAVED',
        message: 'A resposta não pôde ser salva no histórico. Tente de novo.',
      });
    } else if (outcome.failed) {
      const { code, message } = modelUnavailableError();
      writeEvent(res, { type: 'error', code, message });
    } else {
      writeEvent(res, {
        type: 'done',
        emptyResponse: outcome.finishReason === 'length' && outcome.text === '',
      });
    }
    res.end();
  };
}
