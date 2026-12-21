import { isDeepStrictEqual } from 'node:util';
import {
  FieldValue,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { fetchOpenRouterModels, type OpenRouterModel } from '../openrouter/models';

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
  /** Ocultados agora por terem saído da OpenRouter (`hiddenBySync`). */
  hidden: number;
  /** Reexibidos agora: estavam ocultos pela sincronização e voltaram. */
  shown: number;
  unchanged: number;
  /** Curados cujo item veio inválido da OpenRouter (ficam intactos). */
  invalid: number;
  /** Modelos da OpenRouter fora da curadoria (só log, nunca criados). */
  uncurated: number;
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
}

/**
 * `sincronizarModelos` (bloco 3, #86): atualiza os documentos curados de
 * `models/{id}` (casados por `openrouterId`) com o `GET /api/v1/models` da
 * OpenRouter.
 *
 * - Só atualiza os campos de `SYNCED_FIELDS`; não cria modelo novo.
 * - Modelo curado que sai da OpenRouter fica `hidden: true` com
 *   `hiddenBySync: true`; só esse marcador é desfeito quando ele volta. O
 *   `hidden` manual (sem o marcador) nunca é desfeito.
 * - Qualquer falha da API não grava nada: o catálogo fica como estava e a
 *   próxima execução tenta de novo. A escrita é um lote único, com
 *   precondição de `updateTime`: documento editado no meio derruba o lote.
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
    uncurated: 0,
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
    const changes = model ? present(doc.data(), model, summary) : absent(doc.data(), summary);
    if (Object.keys(changes).length === 0) {
      summary.unchanged++;
      continue;
    }
    batch.update(doc.ref, changes, { lastUpdateTime: doc.updateTime });
    writes++;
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

/** Mudanças no documento de um modelo presente na OpenRouter. */
function present(data: DocumentData, model: OpenRouterModel, summary: SyncSummary) {
  const changes: Record<string, unknown> = {};
  for (const field of SYNCED_FIELDS) {
    const next = model[field];
    if (next === undefined) {
      if (field in data) changes[field] = FieldValue.delete();
    } else if (!isDeepStrictEqual(data[field], next)) {
      changes[field] = next;
    }
  }
  if (Object.keys(changes).length > 0) summary.updated++;
  if (data['hiddenBySync'] === true) {
    changes['hidden'] = FieldValue.delete();
    changes['hiddenBySync'] = FieldValue.delete();
    summary.shown++;
  }
  return changes;
}

/** Mudanças no documento de um modelo que não veio na OpenRouter. */
function absent(data: DocumentData, summary: SyncSummary) {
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
