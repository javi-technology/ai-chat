import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { PlanId } from '@ai-chat/shared';
import { errorLogFields } from '../error-log';
import { HttpError, requestRefusedError, safetyUnavailableError } from '../errors';
import { reserveSafetyBudget, settleSafetyBudget } from './budget';
import {
  CLASSIFIER_MAX_TOKENS,
  classificationMessages,
  classificationTokens,
  classify,
  type Stage,
  type Verdict,
} from './classifier';
import {
  classificationWorstCaseNanoUsd,
  globalDailyCapNanoUsd,
  readSafetyConfig,
  type SafetyConfig,
} from './config';
import { checkOutputUnitLimit } from './context-limit';
import { containsProtectedValue } from './protected-match';
import { beginPaidClassification, finishPaidClassification } from './refusals';
import {
  contextSignals,
  contextTexts,
  suspicionSignals,
  type ContextTurn,
  type Signal,
} from './trigger';

/**
 * Fluxo da verificação (#57), em cada etapa: comparador local de valores
 * protegidos → gatilho amplo → (só se suspeita) contador de recusas →
 * orçamento → classificador. Sem suspeita, a etapa passa sem chamada paga;
 * isso não é aprovação semântica (risco aceito pelo dono).
 */
export interface SafetyDeps {
  db: Firestore;
  now: () => Date;
  /** Chave dedicada do classificador (`OPENROUTER_SAFETY_API_KEY`), lida só na hora da chamada. */
  safetyApiKey: () => string;
  safetyFetch?: typeof fetch;
  /** Valores operacionais reais (lidos na hora); só o comparador local os vê. */
  protectedValues: () => readonly string[];
}

export interface StageRequest {
  uid: string;
  planId: PlanId;
  requestId: string;
  /** Contexto que vai (ou foi) ao gerador. */
  turns: readonly ContextTurn[];
  /** Cancelamento do cliente. */
  signal: AbortSignal;
  /**
   * Classifica a saída mesmo sem sinal: a mensagem atual tem imagem, que a
   * entrada não verifica (decisão do dono, #83).
   */
  alwaysClassifyOutput?: boolean;
  /**
   * Classifica a entrada mesmo sem sinal: a descrição de uma imagem a gerar
   * (#126), que o gatilho de texto não basta para liberar.
   */
  alwaysClassifyInput?: boolean;
}

function logLocalRefusal(requestId: string, stage: Stage): void {
  logger.info('safety.request_refused', {
    requestId,
    stage,
    category: 'operational_data',
    reason: 'protected_value',
  });
}

async function classifyStage(
  deps: SafetyDeps,
  request: StageRequest,
  stage: Stage,
  signals: readonly Signal[],
  { response, config: alreadyRead }: { response?: string; config?: SafetyConfig } = {},
): Promise<Verdict> {
  const { db, now } = deps;
  const { uid, requestId } = request;
  // Chave e configuração antes de ocupar vaga do contador ou orçamento; o
  // limite da saída já foi conferido em `inspectOutput`.
  let apiKey: string;
  try {
    apiKey = deps.safetyApiKey();
  } catch {
    apiKey = '';
  }
  // `defineSecret` sem valor devolve string vazia: falha fechada já aqui.
  if (apiKey.trim() === '') {
    logger.error('safety.key_unavailable');
    throw safetyUnavailableError();
  }
  const config = alreadyRead ?? (await readSafetyConfig(db, requestId));
  const payloadTokens = classificationTokens(
    classificationMessages(stage, request.turns, response),
  );
  const slot = await beginPaidClassification(db, uid, now());
  try {
    await reserveSafetyBudget(db, {
      uid,
      planId: request.planId,
      requestId,
      stage,
      worstCaseNanoUsd: classificationWorstCaseNanoUsd(
        config,
        payloadTokens,
        CLASSIFIER_MAX_TOKENS,
      ),
      globalCapNanoUsd: globalDailyCapNanoUsd(config),
      now: now(),
    });
  } catch (error) {
    // Nenhuma chamada aconteceu: devolve a vaga do contador.
    await finishPaidClassification(db, uid, slot, 'allowed');
    throw error;
  }
  const started = performance.now();
  const verdict = await classify(stage, request.turns, response, {
    apiKey,
    signal: request.signal,
    ...(deps.safetyFetch ? { fetch: deps.safetyFetch } : {}),
  });
  const durationMs = Math.round(performance.now() - started);
  await settleSafetyBudget(db, { uid, requestId, stage, costNanoUsd: verdict.costNanoUsd });
  await finishPaidClassification(
    db,
    uid,
    slot,
    verdict.kind === 'allow' ? 'allowed' : verdict.kind === 'block' ? 'refused' : 'failed',
  );
  logger.info('safety.classified', {
    requestId,
    stage,
    decision: verdict.kind,
    category: verdict.kind === 'block' ? verdict.category : null,
    reason: verdict.kind === 'failure' ? verdict.reason : null,
    signals,
    costNanoUsd: verdict.costNanoUsd,
    durationMs,
  });
  return verdict;
}

/**
 * Etapa de entrada, antes de qualquer reserva ou chamada ao gerador.
 * Recusa: `422 REQUEST_REFUSED`. Falha da classificação exigida: `503`, e também
 * `config/safety` ausente ou inválido, mesmo sem suspeita na entrada (#104).
 * Devolve `aborted` quando o cliente saiu durante a classificação.
 */
export async function inspectInput(
  deps: SafetyDeps,
  request: StageRequest,
): Promise<'pass' | 'aborted'> {
  const values = deps.protectedValues();
  if (contextTexts(request.turns).some((text) => containsProtectedValue(text, values))) {
    logLocalRefusal(request.requestId, 'input');
    throw requestRefusedError('operational_data');
  }
  // A saída pode precisar do classificador (sempre, com imagem): sem o config,
  // ela seria gerada e cobrada para depois ser retida.
  const config = await readSafetyConfig(deps.db, request.requestId);
  const signals: Signal[] = contextSignals(request.turns);
  if (request.alwaysClassifyInput) signals.push('image_generation');
  if (signals.length === 0) return 'pass';
  const verdict = await classifyStage(deps, request, 'input', signals, { config });
  if (verdict.kind === 'allow') return 'pass';
  if (verdict.kind === 'block') throw requestRefusedError(verdict.category);
  if (verdict.reason === 'aborted') return 'aborted';
  throw safetyUnavailableError();
}

export type OutputDecision =
  { kind: 'deliver' } | { kind: 'withhold'; error: HttpError } | { kind: 'aborted' };

/**
 * Etapa de saída, sobre a resposta inteira retida. Nada é entregue sem
 * `deliver`; recusa, falha ou teto viram `withhold` com o erro para o SSE.
 */
export async function inspectOutput(
  deps: SafetyDeps,
  request: StageRequest,
  response: string,
): Promise<OutputDecision> {
  if (containsProtectedValue(response, deps.protectedValues())) {
    logLocalRefusal(request.requestId, 'output');
    return { kind: 'withhold', error: requestRefusedError('operational_data') };
  }
  // Limite de 32 mil para TODA saída (decisão do dono), com ou sem sinais,
  // antes do gatilho, da configuração e da chave.
  try {
    checkOutputUnitLimit(request.turns, response);
  } catch (error) {
    if (error instanceof HttpError) return { kind: 'withhold', error };
    throw error;
  }
  const signals: Signal[] = suspicionSignals(response);
  if (request.alwaysClassifyOutput) signals.push('image');
  if (signals.length === 0) return { kind: 'deliver' };
  let verdict: Verdict;
  try {
    // Sem repassar o config da entrada: ele pode ter mudado durante a geração.
    verdict = await classifyStage(deps, request, 'output', signals, { response });
  } catch (error) {
    if (error instanceof HttpError) return { kind: 'withhold', error };
    logger.error('safety.output_check_failed', {
      requestId: request.requestId,
      ...errorLogFields(error),
    });
    return { kind: 'withhold', error: safetyUnavailableError() };
  }
  if (verdict.kind === 'allow') return { kind: 'deliver' };
  if (verdict.kind === 'block') {
    return { kind: 'withhold', error: requestRefusedError(verdict.category) };
  }
  if (verdict.reason === 'aborted') return { kind: 'aborted' };
  return { kind: 'withhold', error: safetyUnavailableError() };
}
