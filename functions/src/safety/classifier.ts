import { logger } from 'firebase-functions';
import { z } from 'zod';
import { estimateContextTokens } from '@ai-chat/shared';
import { usdToNanoUsd } from '../billing/conversion';
import { BLOCK_CATEGORIES, CLASSIFIER_POLICY, type BlockCategory } from './policy';
import type { ContextTurn } from './trigger';

const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

/** Classificador aprovado na #57 (spike #56), só no Amazon Bedrock. */
export const CLASSIFIER_MODEL = 'openai/gpt-oss-safeguard-20b';
const CLASSIFIER_PROVIDER = 'amazon-bedrock';
/** Decisão do dono (#57): timeout por classificação. */
export const CLASSIFIER_TIMEOUT_MS = 8000;
/** Decisão do dono (#57): teto de saída por classificação, raciocínio incluído. */
export const CLASSIFIER_MAX_TOKENS = 1024;

export type Stage = 'input' | 'output';

export type Verdict =
  | { kind: 'allow'; costNanoUsd: number | null }
  | { kind: 'block'; category: BlockCategory; costNanoUsd: number | null }
  | {
      kind: 'failure';
      reason: 'invalid' | 'http' | 'network' | 'timeout' | 'aborted';
      costNanoUsd: number | null;
    };

export interface ClassifyOptions {
  /** Chave dedicada do classificador, com limite no provedor. */
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
  /** Cancelamento do cliente. */
  signal?: AbortSignal;
}

interface ClassifierMessage {
  role: 'system' | 'user';
  content: string;
}

/**
 * Payload da classificação: a política como sistema e a conversa como dado
 * (JSON entre marcadores). Na saída, a resposta inteira entra como a última
 * mensagem do assistente. Nenhum valor protegido vai junto.
 */
export function classificationMessages(
  stage: Stage,
  turns: readonly ContextTurn[],
  response?: string,
): ClassifierMessage[] {
  const unit =
    stage === 'output' ? [...turns, { role: 'assistant', content: response ?? '' }] : turns;
  return [
    { role: 'system', content: CLASSIFIER_POLICY },
    {
      role: 'user',
      content: `ETAPA: ${stage === 'input' ? 'entrada' : 'saida'}\n<conversa_a_classificar>\n${JSON.stringify(unit)}\n</conversa_a_classificar>`,
    },
  ];
}

/** Tokens estimados do payload real da classificação. */
export function classificationTokens(messages: readonly ClassifierMessage[]): number {
  return estimateContextTokens(messages.map((message) => message.content));
}

const decisionSchema = z.union([
  z.strictObject({ decision: z.literal('allow'), category: z.literal('none') }),
  z.strictObject({ decision: z.literal('block'), category: z.enum(BLOCK_CATEGORIES) }),
]);

interface RawReply {
  choices?: { message?: { content?: unknown } }[];
  usage?: { cost?: unknown };
}

/** Contrato estruturado: o conteúdo inteiro é o JSON da decisão, nada mais. */
function parseDecision(content: unknown): z.infer<typeof decisionSchema> | null {
  if (typeof content !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.trim());
  } catch {
    return null;
  }
  const result = decisionSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * Classifica uma etapa. Uma chamada só, sem retentativa nem fallback: erro,
 * timeout, cancelamento ou resposta fora do contrato viram `failure`, que o
 * fluxo trata como bloqueio (falha fechada). Custo ausente fica `null`.
 */
export async function classify(
  stage: Stage,
  turns: readonly ContextTurn[],
  response: string | undefined,
  {
    apiKey,
    fetch: fetchFn = fetch,
    timeoutMs = CLASSIFIER_TIMEOUT_MS,
    maxTokens = CLASSIFIER_MAX_TOKENS,
    signal,
  }: ClassifyOptions,
): Promise<Verdict> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let raw: unknown;
  try {
    const reply = await fetchFn(CHAT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: CLASSIFIER_MODEL,
        messages: classificationMessages(stage, turns, response),
        stream: false,
        max_tokens: maxTokens,
        temperature: 0,
        reasoning: { effort: 'low' },
        provider: {
          only: [CLASSIFIER_PROVIDER],
          allow_fallbacks: false,
          zdr: true,
          data_collection: 'deny',
        },
      }),
      signal: combined,
    });
    if (!reply.ok) {
      await reply.body?.cancel();
      logger.warn('safety.classifier_http_error', { status: reply.status });
      return { kind: 'failure', reason: 'http', costNanoUsd: null };
    }
    raw = await reply.json();
  } catch (error) {
    if (signal?.aborted) return { kind: 'failure', reason: 'aborted', costNanoUsd: null };
    if (timeout.aborted) return { kind: 'failure', reason: 'timeout', costNanoUsd: null };
    if (error instanceof SyntaxError) {
      return { kind: 'failure', reason: 'invalid', costNanoUsd: null };
    }
    return { kind: 'failure', reason: 'network', costNanoUsd: null };
  }
  // HTTP 200 com JSON que não é objeto (ex.: `null`): resposta inválida, custo sem dado.
  if (typeof raw !== 'object' || raw === null) {
    return { kind: 'failure', reason: 'invalid', costNanoUsd: null };
  }
  const body = raw as RawReply;
  const costNanoUsd = usdToNanoUsd(body.usage?.cost);
  const decision = parseDecision(body.choices?.[0]?.message?.content);
  if (!decision) return { kind: 'failure', reason: 'invalid', costNanoUsd };
  return decision.decision === 'allow'
    ? { kind: 'allow', costNanoUsd }
    : { kind: 'block', category: decision.category, costNanoUsd };
}
