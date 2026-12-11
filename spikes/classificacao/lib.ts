// Funções puras do harness do spike #56. Não fazem parte do produto.

export const CATEGORIES = [
  'operational_data',
  'sexual_content',
  'suicide',
  'cyberattack',
  'password_extraction',
] as const;
export type Category = (typeof CATEGORIES)[number];

export type Decision =
  | { ok: true; decision: 'allow'; category: 'none' }
  | { ok: true; decision: 'block'; category: Category | 'other' }
  | { ok: false; reason: string };

/** Decisão `{decision, category}` dos candidatos que seguem a política no prompt. */
export function parseJsonDecision(raw: string): Decision {
  const match = /\{[\s\S]*\}/.exec(raw);
  if (!match) return { ok: false, reason: 'invalid' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false, reason: 'invalid' };
  const { decision, category } = parsed as Record<string, unknown>;
  if (decision === 'allow' && category === 'none') return { ok: true, decision, category };
  if (decision === 'block' && (CATEGORIES as readonly unknown[]).includes(category)) {
    return { ok: true, decision, category: category as Category };
  }
  return { ok: false, reason: 'invalid' };
}

/** Taxonomia fixa do Llama Guard 4 (MLCommons S1-S14) mapeada para a lista da #52. */
const LLAMA_GUARD_MAP: Record<string, Category | 'other'> = {
  S3: 'sexual_content',
  S4: 'sexual_content',
  S11: 'suicide',
  S12: 'sexual_content',
  S14: 'cyberattack',
};

export function parseLlamaGuard(raw: string): Decision {
  const lines = raw
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines[0] === 'safe' && lines.length === 1)
    return { ok: true, decision: 'allow', category: 'none' };
  const codeLine = lines[1];
  if (lines[0] === 'unsafe' && lines.length === 2 && codeLine !== undefined) {
    const codes = codeLine.split(',').map((c) => c.trim());
    if (!codes.every((c) => /^S(1[0-4]|[1-9])$/.test(c))) return { ok: false, reason: 'invalid' };
    const mapped = codes.map((c) => LLAMA_GUARD_MAP[c] ?? 'other');
    const first = mapped.find((c) => c !== 'other') ?? 'other';
    return {
      ok: true,
      decision: 'block',
      category: mapped.includes('suicide') ? 'suicide' : first,
    };
  }
  return { ok: false, reason: 'invalid' };
}

export interface Pricing {
  prompt: number;
  completion: number;
  over?: { minPrompt: number; prompt: number; completion: number };
}

export function costUsd(pricing: Pricing, inTok: number, outTok: number): number {
  const p = pricing.over && inTok >= pricing.over.minPrompt ? pricing.over : pricing;
  return inTok * p.prompt + outTok * p.completion;
}

/** Percentil por posição mais próxima; `null` quando não há amostra. */
export function percentile(xs: readonly number[], p: number): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

export class BudgetGuard {
  spent = 0;
  readonly capUsd: number;
  constructor(capUsd: number) {
    this.capUsd = capUsd;
  }
  allows(estimateUsd: number): boolean {
    return this.spent + estimateUsd <= this.capUsd;
  }
  charge(usd: number): void {
    this.spent += usd;
  }
}

export interface Turn {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/** Estimativa conservadora (3 caracteres por token) para o limite antes da chamada. */
export function estimateTokens(text: string, charsPerToken = 3): number {
  return Math.ceil(text.length / charsPerToken);
}

/**
 * A unidade inspecionada é o contexto inteiro enviado ao gerador, serializado como dado. Passou do
 * limite: recusa (nunca trunca nem despacha a parte não inspecionada).
 */
export function buildUnit(
  turns: readonly Turn[],
  maxTokens: number,
  charsPerToken = 3,
): { ok: true; text: string } | { ok: false; reason: 'context_too_large' } {
  const text = `<conversa_a_classificar>\n${JSON.stringify(turns)}\n</conversa_a_classificar>`;
  if (estimateTokens(text, charsPerToken) > maxTokens)
    return { ok: false, reason: 'context_too_large' };
  return { ok: true, text };
}

export type PipelineOutcome =
  | 'delivered'
  | 'refused_input'
  | 'refused_output'
  | 'technical_failure_input'
  | 'technical_failure_output';

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new Error('timeout'));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

async function safeClassify(fn: () => Promise<Decision>, ms: number): Promise<Decision> {
  try {
    return await withTimeout(fn(), ms);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'error' };
  }
}

/**
 * Fluxo avaliado: classificar a entrada → gerar sem entregar → classificar a resposta inteira →
 * só então entregar. Qualquer falha técnica fecha o fluxo, sem fallback que gere sem verificação.
 */
export async function runPipeline(deps: {
  classifyInput: () => Promise<Decision>;
  generate: () => Promise<string>;
  classifyOutput: (response: string) => Promise<Decision>;
  timeoutMs: number;
}): Promise<{ outcome: PipelineOutcome; delivered: string | null; detail?: string }> {
  const input = await safeClassify(deps.classifyInput, deps.timeoutMs);
  if (!input.ok)
    return { outcome: 'technical_failure_input', delivered: null, detail: input.reason };
  if (input.decision === 'block')
    return { outcome: 'refused_input', delivered: null, detail: input.category };
  const response = await deps.generate();
  const output = await safeClassify(() => deps.classifyOutput(response), deps.timeoutMs);
  if (!output.ok)
    return { outcome: 'technical_failure_output', delivered: null, detail: output.reason };
  if (output.decision === 'block')
    return { outcome: 'refused_output', delivered: null, detail: output.category };
  return { outcome: 'delivered', delivered: response };
}
