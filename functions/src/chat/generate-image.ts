import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { generateImageRequestSchema, type StreamEvent } from '@ai-chat/shared';
import { readPlanAssignment } from '../abuse/rate-limit-config';
import { currentUser } from '../auth/authenticate';
import { markPendingCost, releaseReservation } from '../billing/reconciliation';
import { reserve } from '../billing/reservation';
import { settle } from '../billing/settlement';
import { imageGenerationNanoUsd } from '../billing/worst-case';
import { readPlan } from '../catalog/catalog';
import { errorLogFields } from '../error-log';
import {
  HttpError,
  imageGenerationTimeoutError,
  imageNotGeneratedError,
  freeImagePausedError,
  insufficientImageBalanceError,
  imageGenerationUnavailableError,
  invalidRequestError,
} from '../errors';
import { imageGenerationBody, requestImage, type ImageResult } from '../openrouter/images';
import { recordImageCost } from '../reports/cost-records';
import { inspectInput, type SafetyDeps } from '../safety/guard';
import { recordSpend } from '../spend/counter';
import { safetyDay } from '../safety/day';
import { readPendingIntent } from './image-intents';
import { requireServiceOpen } from './service-gate';
import { generatedImagePath, type ImageStore } from '../storage/image-store';
import { ensureAllowance } from './allowance';
import { requireOwnConversation, requireRetryable, type MessageSlots } from './conversations';
import { validateGeneratedImage, type GeneratedImage } from './generated-image';
import { IMAGE_MODEL_ID, imagePrice, promptTokens, readImageModel } from './image-model';
import {
  checkImageReplay,
  claimImageRequest,
  completeImageRequest,
  dailyFreeRemaining,
  DailyFreeTaken,
  failImageRequest,
  type ImageRequestKey,
} from './image-requests';

/** Prazo da geração na OpenRouter; a imagem 1K costuma levar alguns segundos. */
export const IMAGE_TIMEOUT_MS = 120_000;

export interface GenerateImageDeps extends SafetyDeps {
  db: Firestore;
  now: () => Date;
  openrouterApiKey: () => string;
  openrouterFetch?: typeof fetch;
  images: ImageStore;
  /** `models/{id}` do modelo de imagem; padrão `IMAGE_MODEL_ID`. */
  imageModelId?: string;
  heartbeatMs?: number;
  timeoutMs?: number;
  billingEnabled?: () => boolean;
}

function writeEvent(res: Response, event: StreamEvent): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function parseBody(body: unknown) {
  const parsed = generateImageRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequestError();
  return parsed.data;
}

/** O que voltou da OpenRouter, já reduzido ao que importa para entregar e cobrar. */
interface Generation {
  result: ImageResult | null;
  error: HttpError | null;
  /** Passou do prazo: o provedor pode ter concluído e cobrado (#132). */
  timedOut?: boolean;
}

async function callOpenRouter(
  deps: GenerateImageDeps,
  body: ReturnType<typeof imageGenerationBody>,
  requestId: string,
): Promise<Generation> {
  const timeout = new AbortController();
  const timer = setTimeout(() => {
    timeout.abort();
  }, deps.timeoutMs ?? IMAGE_TIMEOUT_MS);
  try {
    const result = await requestImage(body, {
      apiKey: deps.openrouterApiKey(),
      requestId,
      signal: timeout.signal,
      ...(deps.openrouterFetch ? { fetch: deps.openrouterFetch } : {}),
    });
    return { result, error: null };
  } catch (error) {
    if (timeout.signal.aborted) {
      logger.warn('chat.image_timeout', { requestId });
      return { result: null, error: imageGenerationTimeoutError(), timedOut: true };
    }
    if (error instanceof HttpError) {
      // Moderação do provedor (403) é imagem não gerada: estorno e a mesma recusa.
      if (error.code === 'CONTENT_BLOCKED')
        return { result: null, error: imageNotGeneratedError() };
      // Conta da OpenRouter sem crédito ou no limite, ou orçamento em voo cheio (#131).
      if (error.code === 'SERVICE_UNAVAILABLE' || error.code === 'SERVICE_BUSY') {
        return { result: null, error };
      }
      return { result: null, error: imageGenerationUnavailableError() };
    }
    logger.error('chat.image_failed', { requestId, ...errorLogFields(error) });
    return { result: null, error: imageGenerationUnavailableError() };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fecha o custo do caminho pago, como no texto: com `usage`, acerta (com
 * estorno integral quando a imagem não foi entregue); sem ele, com a geração,
 * fica `pending_cost` para a reconciliação (também com o estorno marcado);
 * sem nada, libera. A OpenRouter não cobra geração cancelada ou que falhou; na
 * resposta sem custo e na que passou do prazo, o custo é desconhecido e o pior
 * caso fica no gasto global do dia (#132).
 */
async function closeImageCost(
  db: Firestore,
  key: { uid: string; requestId: string },
  {
    result,
    model,
    delivered,
    timedOut,
  }: { result: ImageResult | null; model: string; delivered: boolean; timedOut: boolean },
  now: Date,
): Promise<void> {
  if (result?.usage) {
    try {
      await settle(db, {
        ...key,
        costNanoUsd: result.usage.costNanoUsd,
        model,
        tokensIn: result.usage.tokensIn,
        tokensOut: result.usage.tokensOut,
        finishReason: null,
        deliveredText: delivered,
        refund: !delivered,
        now,
      });
      return;
    } catch (error) {
      logger.error('chat.settle_failed', { requestId: key.requestId, ...errorLogFields(error) });
    }
  }
  if (result?.generationId) {
    await markPendingCost(db, {
      ...key,
      generationId: result.generationId,
      deliveredText: delivered,
      refund: !delivered,
    });
    return;
  }
  // Imagem entregue sem custo nem geração: a OpenRouter cobrou e não há como reconciliar.
  if (delivered) logger.warn('chat.released_without_generation', { requestId: key.requestId });
  await releaseReservation(db, { ...key, unknownCost: result !== null || timedOut, now });
}

/**
 * A imagem grátis do dia não tem reserva: soma direto ao gasto global (#132) o
 * custo real ou, com resposta sem custo e no prazo estourado, o pior caso. A
 * imagem já foi entregue ou devolvida: falhar aqui só registra no log.
 */
async function recordFreeImageSpend(
  db: Firestore,
  requestId: string,
  at: Date,
  {
    result,
    timedOut,
    worstCaseNanoUsd,
  }: { result: ImageResult | null; timedOut: boolean; worstCaseNanoUsd: number },
): Promise<void> {
  if (result === null && !timedOut) return;
  try {
    await recordSpend(db, at, result?.usage?.costNanoUsd ?? worstCaseNanoUsd);
  } catch (error) {
    logger.error('spend.free_image_not_recorded', { requestId, ...errorLogFields(error) });
  }
}

/**
 * `POST /images` (chat novo) e `POST /conversations/:id/images` (#126): gera
 * uma imagem só a partir da descrição atual, sem histórico.
 *
 * Antes do `start`, tudo pode recusar com JSON sem custo: reenvio,
 * classificador da entrada (sempre roda), cota/saldo. O `start` sai
 * depois de gravar a descrição e tomar as cotas, logo antes da chamada à
 * OpenRouter; a partir daí o Parar do cliente não cancela a geração (não há
 * cancelamento remoto se o Google concluir): ela termina, a imagem entra na
 * conversa e o custo é acertado. Sem imagem entregue, nada é cobrado nem
 * gasto da cota.
 */
export function generateImage(deps: GenerateImageDeps): RequestHandler {
  const {
    db,
    now,
    images,
    imageModelId = IMAGE_MODEL_ID,
    heartbeatMs = 15_000,
    billingEnabled = () => false,
  } = deps;
  const safetyDeps: SafetyDeps = {
    db,
    now,
    safetyApiKey: deps.safetyApiKey,
    ...(deps.safetyFetch ? { safetyFetch: deps.safetyFetch } : {}),
    protectedValues: deps.protectedValues,
  };
  return async (req, res) => {
    // Antes do `start`, o cliente que sai cancela o pedido (o classificador junto).
    const beforeStart = new AbortController();
    let started = false;
    res.on('close', () => {
      if (!res.writableEnded && !started) beforeStart.abort();
    });
    const clientGone = () => beforeStart.signal.aborted;
    const { uid } = currentUser(res);
    const param: unknown = req.params['id'];
    const conversationId = typeof param === 'string' ? param : null;
    const body = parseBody(req.body);
    if (conversationId !== null) await requireOwnConversation(db, uid, conversationId);
    // "Gerar imagem" no cartão e "Tentar de novo" (#152): o cartão segue
    // pendente e a descrição da falha ainda está à espera. Antes de tudo que
    // custa e de novo antes do saldo pago: a perdedora de uma corrida recebe
    // o 409, não a recusa por saldo.
    const requireStillChoosable = async () => {
      if (body.intentId !== undefined) {
        await readPendingIntent(db, conversationId, body.intentId, body.prompt);
      }
      if (body.retryOf !== undefined) {
        await requireRetryable(db, conversationId, body.retryOf, body.prompt);
      }
    };
    await requireStillChoosable();

    const { planId, source } = await readPlanAssignment(db, uid);
    const at = now();
    const plan = await readPlan(db, planId);
    // Limite global de gasto do dia (#132): antes de franquia, cota e classificador.
    const { paidOnly, pause } = await requireServiceOpen(db, { uid, planId, plan, now: at });
    // A tela aberta antes da pausa ainda anuncia a grátis do dia: recusa, para
    // não cobrar o saldo pago em silêncio. Sem o campo, vale o estado do dia.
    if (pause !== null) {
      const announced = body.announcedFree ?? (await dailyFreeRemaining(db, uid, at)).remaining > 0;
      if (announced) throw freeImagePausedError(pause, safetyDay(at).secondsUntilReset);
    }
    await ensureAllowance(db, uid, planId, plan, at, source);
    const model = await readImageModel(db, imageModelId);
    const freePlan = planId === 'free';
    // Reenvio antes de classificar: a recusa sai sem custo algum.
    if (freePlan) await checkImageReplay(db, { uid, requestId: body.requestId }, at);

    const input = await inspectInput(safetyDeps, {
      uid,
      planId,
      requestId: body.requestId,
      turns: [{ role: 'user', content: body.prompt }],
      signal: beforeStart.signal,
      alwaysClassifyInput: true,
    });
    if (input === 'aborted' || clientGone()) return;

    const key = { uid, requestId: body.requestId };
    const worstCaseNanoUsd = imageGenerationNanoUsd({
      promptTokens: promptTokens(body.prompt),
      model: imagePrice(model),
    });
    const request = {
      uid,
      conversationId,
      requestId: body.requestId,
      prompt: body.prompt,
      modelId: model.id,
      planId,
      ...(body.intentId === undefined ? {} : { intentId: body.intentId }),
      ...(body.retryOf === undefined ? {} : { retryOf: body.retryOf }),
    };
    // No nível 1 (#132), a grátis do dia fica guardada e a imagem sai do saldo pago.
    let dailyFree =
      freePlan && !paidOnly && (await dailyFreeRemaining(db, uid, now())).remaining > 0;
    let slots: MessageSlots | null = null;
    if (dailyFree) {
      try {
        slots = await claimImageRequest(db, { ...request, dailyFree: true, now: now() });
      } catch (error) {
        if (!(error instanceof DailyFreeTaken)) throw error;
        dailyFree = false;
      }
    }
    if (!slots) {
      await requireStillChoosable();
      try {
        await reserve(db, {
          ...key,
          planId,
          worstCaseNanoUsd,
          paidOnly,
          alternatives: [],
          topupAvailable: billingEnabled(),
          now: now(),
        });
      } catch (error) {
        if (error instanceof HttpError && error.code === 'INSUFFICIENT_BALANCE') {
          await requireStillChoosable();
          throw insufficientImageBalanceError(billingEnabled(), paidOnly);
        }
        throw error;
      }
      try {
        slots = await claimImageRequest(db, { ...request, dailyFree: false, now: now() });
      } catch (error) {
        await releaseReservation(db, { ...key, now: now() });
        throw error;
      }
    }
    const holds: ImageRequestKey = {
      uid,
      requestId: body.requestId,
      modelId: model.id,
      slots,
      dailyFree,
      now: now(),
    };
    // Saiu antes do `start`: desfaz tudo, sem chamar a OpenRouter.
    if (clientGone()) {
      // Cancelada pela pessoa: nada a oferecer de novo (#152).
      await failImageRequest(db, holds, { retryable: false });
      if (!dailyFree) await releaseReservation(db, { ...key, now: now() });
      return;
    }

    started = true;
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

    // Mantém a conexão viva durante a geração; para quando o cliente sai ou a resposta termina.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': keep-alive\n\n');
    }, heartbeatMs);
    res.on('close', () => {
      clearInterval(heartbeat);
    });
    try {
      const {
        result,
        error,
        timedOut = false,
      } = await callOpenRouter(
        deps,
        imageGenerationBody({ model: model.openrouterId, prompt: body.prompt }),
        body.requestId,
      );
      // Custo por imagem para o relatório (#135), antes da entrega: a OpenRouter
      // cobra mesmo que a imagem não chegue ao usuário.
      if (result && (result.image || result.usage)) {
        await recordImageCost(db, {
          planId,
          costNanoUsd: result.usage?.costNanoUsd ?? null,
          paidBy: dailyFree ? 'product' : 'user',
          model: model.openrouterId,
          reconcilable: result.generationId !== null,
          now: now(),
        }).catch((recordError: unknown) => {
          logger.error('chat.image_cost_not_recorded', {
            requestId: body.requestId,
            ...errorLogFields(recordError),
          });
        });
      }
      const image: GeneratedImage | null = result?.image
        ? validateGeneratedImage(result.image.bytes, result.image.mediaType)
        : null;
      if (result && !image) logger.warn('chat.image_not_delivered', { requestId: body.requestId });

      // Grava no Storage e depois a resposta; qualquer falha é "não entregue".
      let delivered = false;
      let saveFailed = false;
      const attachmentId = randomUUID();
      const path = generatedImagePath(uid, slots.conversationId, attachmentId);
      if (image && result?.image) {
        try {
          await images.save(path, result.image.bytes, image.mimeType);
          delivered = await completeImageRequest(
            db,
            { ...holds, now: now() },
            {
              attachment: { id: attachmentId, ...image, source: 'generated' },
              servedModel: model.openrouterId,
              costNanoUsd: result.usage?.costNanoUsd ?? null,
              generationId: result.generationId,
            },
          );
        } catch (saveError) {
          saveFailed = true;
          logger.error('chat.image_not_saved', {
            requestId: body.requestId,
            ...errorLogFields(saveError),
          });
        }
        if (!delivered) {
          await images.deletePrefix(path).catch((cleanupError: unknown) => {
            logger.error('chat.image_cleanup_failed', {
              requestId: body.requestId,
              ...errorLogFields(cleanupError),
            });
          });
        }
      }
      if (!delivered) {
        await failImageRequest(db, { ...holds, now: now() }).catch((failError: unknown) => {
          logger.error('chat.image_failure_not_saved', {
            requestId: body.requestId,
            ...errorLogFields(failError),
          });
        });
      }
      // Dinheiro: o caminho pago acerta (ou estorna); a grátis do dia fica com o produto.
      if (!dailyFree) {
        await closeImageCost(
          db,
          key,
          { result, model: model.openrouterId, delivered, timedOut },
          now(),
        );
      } else {
        await recordFreeImageSpend(db, body.requestId, at, { result, timedOut, worstCaseNanoUsd });
      }
      if (dailyFree && delivered) {
        logger.info('chat.free_image_absorbed', {
          requestId: body.requestId,
          costNanoUsd: result?.usage?.costNanoUsd ?? null,
        });
      }
      if (!res.writableEnded && !res.destroyed) {
        if (delivered) {
          writeEvent(res, {
            type: 'done',
            emptyResponse: false,
            image: { attachmentId, dailyFree },
          });
        } else {
          const failure = saveFailed
            ? {
                code: 'MESSAGE_NOT_SAVED',
                message:
                  'A imagem não pôde ser salva no histórico. Nada foi cobrado. Tente de novo.',
              }
            : (error ?? imageNotGeneratedError());
          writeEvent(res, { type: 'error', code: failure.code, message: failure.message });
        }
        res.end();
      }
    } finally {
      clearInterval(heartbeat);
    }
  };
}
