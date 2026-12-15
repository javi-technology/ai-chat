import type { RequestHandler, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  estimateContextTokens,
  estimateImageTokens,
  MAX_IMAGES_PER_MESSAGE,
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
import { imageDescriptionWorstCaseNanoUsd, worstCaseNanoUsd } from '../billing/worst-case';
import {
  acceptsImages,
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
  imageDescriptionFailedError,
  invalidRequestError,
  messageTooLongError,
  modelNotInPlanError,
  modelUnavailableError,
} from '../errors';
import {
  chatCompletionBody,
  openChatStream,
  readChatStream,
  type ChatMessage,
  type ChatUsage,
} from '../openrouter/chat';
import { allowsReasoning, type Tier } from '../openrouter/provider';
import { checkInputUnitLimit } from '../safety/context-limit';
import { inspectInput, inspectOutput, type SafetyDeps } from '../safety/guard';
import { GENERATOR_POLICY } from '../safety/policy';
import { effectiveContextTokens } from './catalog-response';
import {
  appendUserMessage,
  attachmentDataUrls,
  attachmentDescriptions,
  listMessages,
  requireOwnConversation,
  saveAssistantMessage,
  type MessageSlots,
  type NewAttachment,
  type StoredMessage,
} from './conversations';
import { validateImage, type ValidatedImage } from './images';
import { ensureAllowance, ensureFreeQuota } from './allowance';
import {
  clampDescription,
  describedImageText,
  IMAGE_DESCRIPTION_MAX_TOKENS,
  IMAGE_DESCRIPTION_PROMPT,
  IMAGE_DESCRIPTION_TOKENS,
  imageStageRequestId,
  readDescriptionModel,
  type ImageDescriber,
  type ImageDescription,
} from './image-description';

export interface SendMessageDeps extends SafetyDeps {
  db: Firestore;
  now: () => Date;
  openrouterApiKey: () => string;
  openrouterFetch?: typeof fetch;
  /** Intervalo do comentário SSE de keep-alive durante silêncio (ADR: 15 s). */
  heartbeatMs?: number;
  /**
   * Conversor de imagem em texto para modelo sem visão (#85). Ausente, imagem
   * para modelo sem visão falha fechado (`422 IMAGE_DESCRIPTION_FAILED`).
   */
  imageDescriber?: ImageDescriber;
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

/** Marcador de imagem no texto, para quem não vê a imagem (classificador, modelo sem visão). */
const IMAGE_MARKER = '[imagem]';

type ContextMessage = ChatMessage & { role: 'user' | 'assistant' };

function withMarkers(content: string, images: number): string {
  return [content, ...Array<string>(images).fill(IMAGE_MARKER)]
    .filter((part) => part !== '')
    .join('\n');
}

/** Texto da mensagem com as descrições das imagens (#85), na ordem dos anexos. */
function withDescriptions(content: string, descriptions: readonly (string | null)[]): string {
  return [content, ...descriptions.map((d) => (d === null ? IMAGE_MARKER : describedImageText(d)))]
    .filter((part) => part !== '')
    .join('\n');
}

/**
 * Contexto que vai ao modelo. Imagens do histórico são reenviadas (decisão do
 * dono, #83); com modelo sem visão viram a descrição salva no anexo (#85) ou,
 * sem ela, o marcador `[imagem]` no texto.
 */
async function buildContext(
  db: Firestore,
  conversationId: string | null,
  current: { content: string; images: readonly string[] },
  vision: boolean,
): Promise<{ context: ContextMessage[]; historyImages: number }> {
  const history = conversationId === null ? [] : await listMessages(db, conversationId);
  const ids = history.flatMap((m) => (m.attachments ?? []).map((a) => a.id));
  const urls =
    conversationId === null || !vision
      ? new Map<string, string>()
      : await attachmentDataUrls(db, conversationId, ids);
  const descriptions =
    conversationId === null || vision
      ? new Map<string, string>()
      : await attachmentDescriptions(db, conversationId, ids);
  const toMessage = ({ role, content, attachments = [] }: StoredMessage): ContextMessage => {
    if (!vision) {
      const texts = attachments.map((a) => descriptions.get(a.id) ?? null);
      return { role, content: withDescriptions(content, texts) };
    }
    const images = attachments.flatMap((a) => urls.get(a.id) ?? []);
    // Anexo que sumiu do Firestore vira o marcador: nunca mensagem vazia.
    const text = withMarkers(content, attachments.length - images.length);
    return images.length === 0 ? { role, content: text } : { role, content: text, images };
  };
  const context: ContextMessage[] = [
    ...history
      .filter((message) => message.content !== '' || (message.attachments?.length ?? 0) > 0)
      .map(toMessage),
    current.images.length === 0
      ? { role: 'user', content: current.content }
      : { role: 'user', content: current.content, images: current.images },
  ];

  return { context, historyImages: ids.length };
}

function imageCount(context: readonly ContextMessage[]): number {
  return context.reduce((sum, message) => sum + (message.images?.length ?? 0), 0);
}

/** O que o classificador vê: só texto, com o marcador no lugar de cada imagem. */
function safetyTurns(context: readonly ContextMessage[]) {
  return context.map(({ role, content, images = [] }) => ({
    role,
    content: withMarkers(content, images.length),
  }));
}

/**
 * O que pesa no pior caso de uma mensagem, para comparar modelos (`402` e
 * cota do Free): o texto do contexto, as imagens que iriam direto a um
 * modelo com visão e as que um modelo sem visão recebe convertidas (#85).
 */
interface MessageShape {
  textTokens: number;
  /** Imagens que iriam direto a um modelo com visão: as do histórico e as novas. */
  visionImages: number;
  /** Imagens novas, que um modelo sem visão recebe convertidas (as do histórico já são texto). */
  newImages: number;
  /** Pior caso da conversão de uma imagem; `null` sem conversão disponível. */
  conversionNanoUsd: () => Promise<number | null>;
}

/**
 * Pior caso da mensagem no modelo (com a conversão das imagens quando ele não
 * tem visão), ou `null` se ele não pode recebê-la.
 */
async function messageWorstCase(
  model: CatalogEntry,
  maxTokens: number,
  { textTokens, visionImages, newImages, conversionNanoUsd }: MessageShape,
): Promise<number | null> {
  if (acceptsImages(model)) {
    return worstCaseNanoUsd({
      inputTokens: textTokens + estimateImageTokens(visionImages),
      maxTokens,
      models: [modelPrice(model)],
      images: visionImages,
    });
  }
  const answer = worstCaseNanoUsd({
    inputTokens: textTokens + newImages * IMAGE_DESCRIPTION_TOKENS,
    maxTokens,
    models: [modelPrice(model)],
  });
  if (newImages === 0) return answer;
  const conversion = await conversionNanoUsd();
  if (conversion === null) return null;
  return answer + newImages * conversion;
}

/** Modelos do plano que caberiam no saldo, para a sugestão do `402`. */
async function alternativesFor(db: Firestore, plan: Plan, shape: MessageShape) {
  const models = (await listModels(db)).filter((model) => plan.tiers.includes(model.tier));
  const alternatives = await Promise.all(
    models.map(async (model) => ({
      modelId: model.id,
      worstCaseNanoUsd: await messageWorstCase(model, plan.maxTokens, shape),
    })),
  );
  return alternatives.filter(
    (a): a is { modelId: string; worstCaseNanoUsd: number } => a.worstCaseNanoUsd !== null,
  );
}

/** Pior caso da conversão de uma imagem pelo modelo de visão (#85). */
function conversionWorstCase(visionModel: CatalogEntry): number {
  return imageDescriptionWorstCaseNanoUsd({
    model: modelPrice(visionModel),
    promptTokens: estimateContextTokens([IMAGE_DESCRIPTION_PROMPT]),
    maxTokens: IMAGE_DESCRIPTION_MAX_TOKENS,
  });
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

/** O que o fechamento de custo lê: do stream do modelo final ou da conversão (#85). */
type CostOutcome = Pick<
  StreamOutcome,
  'text' | 'generationId' | 'servedModel' | 'finishReason' | 'usage' | 'aborted'
>;

/**
 * Fecha o custo da mensagem depois do stream. Com `usage`, acerta na hora;
 * sem ele (abort, erro, stream sem usage), deixa `pending_cost` com o
 * `generationId` para a reconciliação. Sem `generationId` não há o que
 * consultar: libera, com aviso. Ausência de custo nunca vira cobrança zero.
 */
async function closeCost(
  db: Firestore,
  key: { uid: string; requestId: string },
  outcome: CostOutcome,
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
    } catch {
      logger.error('chat.settle_failed', { requestId: key.requestId });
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
 * Conversão que falhou ou voltou vazia (decisão do dono, #85): o usuário não
 * paga. Com `usage`, o custo real fica no ledger com estorno integral; sem
 * ele, a reserva é liberada e o produto absorve o que o provedor cobrar.
 */
async function refundStage(
  db: Firestore,
  key: { uid: string; requestId: string },
  outcome: ImageDescription,
  now: Date,
): Promise<void> {
  if (outcome.usage) {
    try {
      await settle(db, {
        ...key,
        ...outcome.usage,
        model: outcome.servedModel ?? 'unknown',
        finishReason: outcome.finishReason,
        deliveredText: false,
        refund: true,
        now,
      });
      return;
    } catch {
      logger.error('chat.settle_failed', { requestId: key.requestId });
    }
  }
  logger.warn('chat.image_description_cost_absorbed', {
    requestId: key.requestId,
    generationId: outcome.generationId,
  });
  await releaseReservation(db, { ...key, now });
}

/** Conversor que lançou: vale como falha sem custo conhecido. */
const FAILED_DESCRIPTION: ImageDescription = {
  text: '',
  generationId: null,
  servedModel: null,
  finishReason: null,
  usage: null,
  failed: true,
  aborted: false,
};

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
  imageDescriber,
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
    const body = parseBody(req.body);
    if (conversationId !== null) await requireOwnConversation(db, uid, conversationId);

    const planId = await readPlanId(db, uid);
    const plan = await readPlan(db, planId);
    const model: CatalogEntry = await readModel(db, body.modelId);
    if (!plan.tiers.includes(model.tier)) throw modelNotInPlanError();
    const vision = acceptsImages(model);
    // Modelo sem visão recebe a imagem convertida em texto (#85): o modelo de
    // visão é lido antes de qualquer reserva, e falta dele falha fechado.
    const pendingImages = vision ? 0 : body.attachments.length;
    let converter: { describer: ImageDescriber; model: CatalogEntry } | null = null;
    if (pendingImages > 0) {
      if (!imageDescriber) {
        logger.error('chat.image_description_unconfigured');
        throw imageDescriptionFailedError();
      }
      converter = { describer: imageDescriber, model: await readDescriptionModel(db) };
    }
    const visionModel = converter?.model;
    let conversion: Promise<number | null> | null = null;
    // Pior caso de uma conversão, para modelo sem visão como alternativa no
    // `402` e na cota do Free; lido uma vez, e só quando preciso.
    const conversionNanoUsd = () =>
      (conversion ??= (visionModel ? Promise.resolve(visionModel) : readDescriptionModel(db))
        .then(conversionWorstCase)
        .catch(() => null));

    const { context, historyImages } = await buildContext(
      db,
      conversationId,
      {
        content: body.content,
        images: vision ? body.attachments.map((image) => image.dataUrl) : [],
      },
      vision,
    );
    const images = imageCount(context);
    // O classificador vê o marcador no lugar da imagem ainda não convertida.
    const turns = safetyTurns(context).map((turn, index) =>
      index === context.length - 1
        ? { ...turn, content: withMarkers(turn.content, pendingImages) }
        : turn,
    );
    const textTokens = estimateContextTokens(context.map((message) => message.content));
    // Decisão do dono (#57): a política de sistema vai ao gerador e conta no
    // limite de contexto, mas o custo dela é do produto, fora da reserva e do
    // débito do usuário. Cada imagem entra com o teto estimado de tokens (#83);
    // a convertida, com o teto da descrição (#85).
    const inputTokens =
      textTokens + estimateImageTokens(images) + pendingImages * IMAGE_DESCRIPTION_TOKENS;
    const policyTokens = estimateContextTokens([GENERATOR_POLICY]);
    checkContextLimit(inputTokens + policyTokens, effectiveContextTokens(plan, model));
    // Limite de 32 mil tokens da unidade avaliada, para toda mensagem (#57); a
    // imagem não vai ao classificador, só o marcador.
    checkInputUnitLimit(turns, plan.maxTokens);

    const shape: MessageShape = {
      textTokens,
      visionImages: historyImages + body.attachments.length,
      newImages: body.attachments.length,
      conversionNanoUsd: imageDescriber ? conversionNanoUsd : () => Promise.resolve(null),
    };
    await ensureAllowance(db, uid, planId, plan, now());
    const freeQuota = await ensureFreeQuota(db, {
      uid,
      planId,
      model,
      worstCaseFor: (entry) => messageWorstCase(entry, plan.maxTokens, shape),
      now: now(),
    });
    // Com imagem no contexto, a resposta é sempre classificada (decisão do
    // dono, #83): o conteúdo da imagem não passa pela verificação de entrada.
    const stageRequest = {
      uid,
      planId,
      requestId: body.requestId,
      turns,
      alwaysClassifyOutput: images + pendingImages > 0,
    };
    // Entrada verificada antes de reservar ou gerar: recusa e falha não
    // reservam nem debitam a geração.
    const input = await inspectInput(safetyDeps, { ...stageRequest, signal: upstream.signal });
    if (input === 'aborted' || clientGone()) return;

    const key = { uid, requestId: body.requestId };
    // Cada conversão é uma etapa com reserva própria, criada junto da
    // principal: o saldo cobre a soma, e cada chamada acerta pelo seu custo.
    const stages = converter
      ? body.attachments.map((_, index) => ({
          requestId: imageStageRequestId(body.requestId, index),
          worstCaseNanoUsd: conversionWorstCase(converter.model),
        }))
      : [];
    await reserve(db, {
      ...(freeQuota ? { freeQuota } : {}),
      ...key,
      worstCaseNanoUsd: worstCaseNanoUsd({
        inputTokens,
        maxTokens: plan.maxTokens,
        models: [modelPrice(model)],
        images,
      }),
      absorbedNanoUsd: worstCaseNanoUsd({
        inputTokens: policyTokens,
        maxTokens: 0,
        models: [modelPrice(model)],
      }),
      ...(stages.length > 0 ? { stages } : {}),
      alternatives: () => alternativesFor(db, plan, shape),
      now: now(),
    });
    /** Devolve a reserva principal e as etapas que ainda não fecharam. */
    const releaseFrom = async (firstOpenStage: number) => {
      await releaseReservation(db, { ...key, now: now() });
      for (const stage of stages.slice(firstOpenStage)) {
        await releaseReservation(db, { uid, requestId: stage.requestId, now: now() });
      }
    };
    // Ninguém mais ouve: devolve o bloqueio sem gerar custo na OpenRouter.
    if (clientGone()) {
      await releaseFrom(0);
      return;
    }

    // Converte cada imagem antes de chamar o modelo final (#85). Falha ou
    // descrição vazia recusa o envio e estorna a conversão (decisão do dono);
    // o abort do cliente cancela a conversão, que fecha como qualquer abort.
    const descriptions: string[] = [];
    for (const [index, stage] of stages.entries()) {
      const image = body.attachments[index];
      if (!converter || !image) break;
      const stageKey = { uid, requestId: stage.requestId };
      // Mesmo padrão do stream final: o generationId vai à reserva da etapa
      // no primeiro chunk, e o custo só fecha depois dessa gravação.
      let stageGenerationRecorded: Promise<void> = Promise.resolve();
      const outcome = await converter.describer
        .describe({
          model: { openrouterId: converter.model.openrouterId, tier: converter.model.tier },
          dataUrl: image.dataUrl,
          signal: upstream.signal,
          onGenerationId: (generationId) => {
            stageGenerationRecorded = recordGenerationId(db, { ...stageKey, generationId }).catch(
              () => {
                logger.error('chat.generation_id_not_recorded', { requestId: stage.requestId });
              },
            );
          },
        })
        .catch(() => FAILED_DESCRIPTION);
      await stageGenerationRecorded;
      if (outcome.aborted) {
        await closeCost(db, stageKey, outcome, now());
        await releaseFrom(index + 1);
        return;
      }
      const text = clampDescription(outcome.text);
      if (outcome.failed || text === '') {
        logger.warn('chat.image_description_failed', { requestId: body.requestId });
        await refundStage(db, stageKey, outcome, now());
        await releaseFrom(index + 1);
        if (clientGone()) return;
        throw imageDescriptionFailedError();
      }
      await closeCost(db, stageKey, outcome, now());
      if (clientGone()) {
        await releaseFrom(index + 1);
        return;
      }
      descriptions.push(text);
    }
    if (descriptions.length > 0) {
      const last = context.length - 1;
      context[last] = { role: 'user', content: withDescriptions(body.content, descriptions) };
      // A saída é classificada com a descrição no contexto.
      stageRequest.turns = safetyTurns(context);
    }

    let stream: ReadableStream<Uint8Array>;
    let slots: MessageSlots;
    try {
      stream = await openChatStream(
        chatCompletionBody({
          model: model.openrouterId,
          tier: model.tier,
          maxTokens: plan.maxTokens,
          messages: [{ role: 'system', content: GENERATOR_POLICY }, ...context],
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
        {
          content: body.content,
          requestId: body.requestId,
          modelId: model.id,
          images: body.attachments.map((image, index) => {
            const description = descriptions[index];
            return description === undefined ? image : { ...image, description };
          }),
        },
        now(),
      );
    } catch (error) {
      const wasGone = clientGone();
      upstream.abort();
      await releaseReservation(db, { ...key, now: now() });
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
    try {
      for await (const chunk of readChatStream(stream)) {
        const firstGenerationId = outcome.generationId === null ? chunk.generationId : null;
        outcome.servedModel = chunk.model ?? outcome.servedModel;
        outcome.finishReason = chunk.finishReason ?? outcome.finishReason;
        outcome.usage = chunk.usage ?? outcome.usage;
        outcome.reasoningTokens = chunk.reasoningTokens ?? outcome.reasoningTokens;
        if (chunk.error) outcome.failed = true;
        // Retida: nada vai ao cliente antes da verificação da resposta inteira.
        outcome.text += chunk.text;
        if (firstGenerationId !== null) {
          outcome.generationId = firstGenerationId;
          generationRecorded = recordGenerationId(db, {
            ...key,
            generationId: firstGenerationId,
          }).catch(() => {
            logger.error('chat.generation_id_not_recorded', { requestId: key.requestId });
          });
        }
      }
    } catch {
      if (clientGone()) outcome.aborted = true;
      else {
        outcome.failed = true;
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
        },
        now(),
      );
    } catch {
      saved = false;
      logger.error('chat.assistant_message_not_saved', { requestId: body.requestId });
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
      const { code, message } = modelUnavailableError();
      writeEvent(res, { type: 'error', code, message });
    } else {
      if (outcome.text !== '') writeEvent(res, { type: 'delta', text: outcome.text });
      writeEvent(res, {
        type: 'done',
        emptyResponse: outcome.finishReason === 'length' && outcome.text === '',
      });
    }
    res.end();
  };
}
