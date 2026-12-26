import { isDeepStrictEqual } from 'node:util';
import {
  FieldValue,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { fetchOpenRouterModels, type OpenRouterModel } from '../openrouter/models';
import { fetchZdrModelIds } from '../openrouter/zdr';
import {
  PENDING_PRICES_FIELD,
  readPriceAlertPercent,
  reviewPrices,
  type PriceChange,
  type PriceReview,
} from './price-review';

/** Campos que a sincronização copia da OpenRouter; o resto do documento é editorial. */
const SYNCED_FIELDS = [
  'contextTokens',
  'promptNanoUsdPerMTokens',
  'completionNanoUsdPerMTokens',
  'inputModalities',
  'outputModalities',
  'imageNanoUsdPerImage',
  'imageOutputNanoUsdPerMTokens',
] as const satisfies readonly (keyof OpenRouterModel)[];

export interface SyncSummary {
  kind: 'synced';
  /** Documentos com algum campo sincronizado alterado. */
  updated: number;
  /** Ocultados agora por terem saído da OpenRouter ou ficado sem endpoint ZDR (`hiddenBySync`). */
  hidden: number;
  /** Reexibidos agora: estavam ocultos pela sincronização e voltaram. */
  shown: number;
  unchanged: number;
  /** Curados cujo item veio inválido da OpenRouter (ficam intactos). */
  invalid: number;
  /** Modelos com alta de preço retida, à espera de revisão (#134). */
  pendingReview: number;
  /** Modelos da OpenRouter fora da curadoria (só log, nunca criados). */
  uncurated: number;
  /**
   * Checagem de ZDR (#125): `unavailable` quando a lista de endpoints ZDR
   * falhou; aí nenhum `hidden` muda por ZDR (nem para ocultar nem para mostrar).
   */
  zdr: 'checked' | 'unavailable';
}

export type SyncResult =
  | SyncSummary
  | {
      kind: 'failed';
      reason:
        | 'network'
        | 'timeout'
        | 'http'
        | 'invalid_payload'
        | 'missing_curated'
        | 'write_conflict'
        | 'write_failed';
      status?: number;
      /** Código gRPC do erro de escrita (só em `write_failed`). */
      code?: number | string;
    };

export interface SyncOptions {
  fetch?: typeof fetch;
  /** Relógio da data da pendência de preço; injetado nos testes. */
  now?: () => Date;
}

/**
 * `sincronizarModelos` (bloco 3, #86): atualiza os documentos curados de
 * `models/{id}` (casados por `openrouterId`) com o `GET /api/v1/models` da
 * OpenRouter.
 *
 * - Só atualiza os campos de `SYNCED_FIELDS`; não cria modelo novo.
 * - Modelo curado que sai da OpenRouter, ou que fica sem endpoint ZDR em
 *   `GET /api/v1/endpoints/zdr` (#125: o envio exige `zdr: true`), fica
 *   `hidden: true` com `hiddenBySync: true`; só esse marcador é desfeito
 *   quando ele volta. O `hidden` manual (sem o marcador) nunca é desfeito.
 * - Falha na lista de ZDR não derruba a sincronização: preços seguem, e
 *   nenhum `hidden` muda por ZDR até a próxima execução.
 * - Qualquer falha da API não grava nada: o catálogo fica como estava e a
 *   próxima execução tenta de novo. A escrita é um lote único, com
 *   precondição de `updateTime`: documento editado no meio derruba o lote.
 * - Alta de preço acima do percentual configurado não entra: fica em
 *   `pendingPriceIncreases` até ser aprovada (`price-review.ts`, #134). Alta
 *   menor e queda entram sozinhas.
 */
export async function syncModels(db: Firestore, options: SyncOptions = {}): Promise<SyncResult> {
  const docs = (await db.collection('models').get()).docs.filter(
    (doc) => curatedId(doc.get('openrouterId')) !== null,
  );
  const summary: SyncSummary = {
    kind: 'synced',
    updated: 0,
    hidden: 0,
    shown: 0,
    unchanged: 0,
    invalid: 0,
    pendingReview: 0,
    uncurated: 0,
    zdr: 'unavailable',
  };
  if (docs.length === 0) {
    logger.info('catalog.sync_no_curated_models');
    return summary;
  }

  const fetched = await fetchOpenRouterModels(options);
  if (fetched.kind === 'failed') {
    return fail(
      fetched.reason === 'http'
        ? { reason: 'http', status: fetched.status }
        : { reason: fetched.reason },
    );
  }

  const available = new Map(fetched.models.map((model) => [model.openrouterId, model]));
  const invalidIds = new Set(fetched.invalidIds);
  const curatedIds = new Set(docs.map(openrouterIdOf));
  // Exige ao menos um curado válido: só inválidos é payload quebrado, não
  // catálogo; nenhum curado presente é resposta parcial. Item inválido
  // isolado continua tolerado quando há curado válido.
  if (![...curatedIds].some((id) => available.has(id))) {
    const anyInvalid = [...curatedIds].some((id) => invalidIds.has(id));
    return fail({ reason: anyInvalid ? 'invalid_payload' : 'missing_curated' });
  }

  const zdr = await zdrModelIds(curatedIds, options);
  summary.zdr = zdr === null ? 'unavailable' : 'checked';
  const withoutZdr: string[] = [];
  const thresholdPercent = await readPriceAlertPercent(db);
  const now = options.now?.() ?? new Date();
  const priceAlerts: { modelId: string; openrouterId: string; prices: PriceChange[] }[] = [];
  const priceApprovals: { modelId: string; fields: string[] }[] = [];

  const batch = db.batch();
  let writes = 0;
  for (const doc of docs) {
    const openrouterId = openrouterIdOf(doc);
    if (invalidIds.has(openrouterId) && !available.has(openrouterId)) {
      logger.warn('catalog.sync_invalid_model', { modelId: doc.id });
      summary.invalid++;
      continue;
    }
    const model = available.get(openrouterId);
    // `null`: lista de ZDR indisponível; o `hidden` fica como está.
    const hasZdr = zdr === null ? null : zdr.has(openrouterId);
    if (model && hasZdr === false) withoutZdr.push(doc.id);
    const review = model ? reviewPrices(doc.data(), model, thresholdPercent, now) : null;
    if (review) {
      if (review.held.size > 0) summary.pendingReview++;
      if (review.alerts.length > 0) {
        priceAlerts.push({ modelId: doc.id, openrouterId, prices: review.alerts });
      }
      if (review.approved.length > 0) {
        priceApprovals.push({ modelId: doc.id, fields: review.approved });
      }
    }
    const changes =
      model && review
        ? present(doc.data(), model, review, hasZdr, summary)
        : hide(doc.data(), summary);
    if (Object.keys(changes).length === 0) {
      summary.unchanged++;
      continue;
    }
    batch.update(doc.ref, changes, { lastUpdateTime: doc.updateTime });
    writes++;
  }

  if (withoutZdr.length > 0) {
    logger.warn('catalog.sync_without_zdr', { count: withoutZdr.length, modelIds: withoutZdr });
  }

  const uncurated = [...available.keys()].filter((id) => !curatedIds.has(id)).sort();
  summary.uncurated = uncurated.length;
  if (uncurated.length > 0) {
    logger.info('catalog.sync_uncurated_models', {
      count: uncurated.length,
      openrouterIds: uncurated,
    });
  }

  if (writes > 0) {
    try {
      await batch.commit();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // FAILED_PRECONDITION: documento alterado entre a leitura e o lote.
      if (code === FAILED_PRECONDITION) return fail({ reason: 'write_conflict' });
      return fail({
        reason: 'write_failed',
        ...(typeof code === 'number' || typeof code === 'string' ? { code } : {}),
      });
    }
  }
  for (const alert of priceAlerts) {
    logger.warn('catalog.sync_price_alert', { ...alert, thresholdPercent });
  }
  for (const approval of priceApprovals) {
    logger.info('catalog.sync_price_approved', approval);
  }
  logger.info('catalog.sync_done', { ...summary });
  return summary;
}

/** Código gRPC de precondição falha (`lastUpdateTime` diferente). */
const FAILED_PRECONDITION = 9;

/** Slug curado do documento; vazio ou só espaços é rascunho (`null`). */
function curatedId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Slug de um documento já filtrado como curado. */
function openrouterIdOf(doc: QueryDocumentSnapshot): string {
  return curatedId(doc.get('openrouterId')) ?? '';
}

/**
 * Slugs com endpoint ZDR, ou `null` quando a lista falhou ou não traz nenhum
 * curado (resposta parcial: valer-se dela ocultaria o catálogo inteiro).
 */
async function zdrModelIds(
  curatedIds: ReadonlySet<string>,
  options: SyncOptions,
): Promise<ReadonlySet<string> | null> {
  const result = await fetchZdrModelIds(options);
  if (result.kind === 'failed') {
    logger.error('catalog.sync_zdr_failed', {
      reason: result.reason,
      ...(result.reason === 'http' ? { status: result.status } : {}),
    });
    return null;
  }
  if (![...curatedIds].some((id) => result.modelIds.has(id))) {
    logger.error('catalog.sync_zdr_failed', { reason: 'missing_curated' });
    return null;
  }
  return result.modelIds;
}

/**
 * Mudanças no documento de um modelo presente na OpenRouter. `hasZdr`
 * `null` (lista indisponível) não oculta nem reexibe.
 */
function present(
  data: DocumentData,
  model: OpenRouterModel,
  review: PriceReview,
  hasZdr: boolean | null,
  summary: SyncSummary,
) {
  const changes: Record<string, unknown> = {};
  for (const field of SYNCED_FIELDS) {
    if (review.held.has(field)) continue;
    const next = model[field];
    if (next === undefined) {
      if (field in data) changes[field] = FieldValue.delete();
    } else if (!isDeepStrictEqual(data[field], next)) {
      changes[field] = next;
    }
  }
  if (Object.keys(changes).length > 0) summary.updated++;
  if (Object.keys(review.pending).length > 0) {
    if (!isDeepStrictEqual(data[PENDING_PRICES_FIELD], review.pending)) {
      changes[PENDING_PRICES_FIELD] = review.pending;
    }
  } else if (PENDING_PRICES_FIELD in data) {
    changes[PENDING_PRICES_FIELD] = FieldValue.delete();
  }
  if (hasZdr === false) return { ...changes, ...hide(data, summary) };
  if (hasZdr === true && data['hiddenBySync'] === true) {
    changes['hidden'] = FieldValue.delete();
    changes['hiddenBySync'] = FieldValue.delete();
    summary.shown++;
  }
  return changes;
}

/**
 * Oculta pela sincronização, com o marcador que permite reexibir: modelo que
 * saiu da OpenRouter ou que ficou sem endpoint ZDR.
 */
function hide(data: DocumentData, summary: SyncSummary): Record<string, unknown> {
  // Já oculto (à mão ou pela sincronização): nada muda, e o hidden manual
  // não ganha o marcador, para não voltar sozinho.
  if (data['hidden'] === true) return {};
  summary.hidden++;
  return { hidden: true, hiddenBySync: true };
}

function fail(
  failure: Omit<Extract<SyncResult, { kind: 'failed' }>, 'kind'>,
): Extract<SyncResult, { kind: 'failed' }> {
  logger.error('catalog.sync_failed', { ...failure });
  return { kind: 'failed', ...failure };
}

/**
 * Corpo da `sincronizarModelos`: falha lança, para o Cloud Scheduler tentar
 * de novo (`retryConfig`); a mensagem só leva o motivo, sem dado sensível.
 */
export async function runModelSync(db: Firestore, options: SyncOptions = {}): Promise<SyncSummary> {
  const result = await syncModels(db, options);
  if (result.kind === 'failed') {
    throw new Error(`sincronizarModelos falhou: ${result.reason}.`);
  }
  return result;
}
