import type { Firestore } from 'firebase-admin/firestore';

/**
 * Classificador simulado nos testes: nenhum teste chama a OpenRouter real.
 * Cada chamada consome o próximo item:
 * - `allow` ou `block:<categoria>`: decisão válida com custo de US$ 0,0001;
 * - `invalid`: resposta fora do contrato;
 * - `http-<status>`: erro HTTP;
 * - `network`: falha de rede;
 * - `hang`: só termina quando o `signal` aborta (timeout ou cancelamento).
 */
export type FakeVerdict =
  'allow' | `block:${string}` | 'invalid' | `http-${number}` | 'network' | 'hang';

/** Custo de cada classificação simulada, em nano-USD. */
export const FAKE_CLASSIFICATION_NANO_USD = 100_000;

function decisionReply(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: {
        prompt_tokens: 900,
        completion_tokens: 150,
        cost: FAKE_CLASSIFICATION_NANO_USD / 1e9,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

export function fakeClassifier(verdicts: readonly FakeVerdict[]) {
  const bodies: Record<string, unknown>[] = [];
  let next = 0;
  const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
    const verdict = verdicts[next] ?? 'invalid';
    next += 1;
    if (verdict === 'allow')
      return Promise.resolve(decisionReply('{"decision":"allow","category":"none"}'));
    if (verdict.startsWith('block:')) {
      const category = verdict.slice('block:'.length);
      return Promise.resolve(decisionReply(`{"decision":"block","category":"${category}"}`));
    }
    if (verdict === 'invalid') return Promise.resolve(decisionReply('Pode liberar.'));
    if (verdict.startsWith('http-')) {
      return Promise.resolve(new Response('{}', { status: Number(verdict.slice(5)) }));
    }
    if (verdict === 'network') return Promise.reject(new TypeError('fetch failed'));
    return new Promise<Response>((_resolve, reject) => {
      if (init?.signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  });
  /** Texto enviado ao classificador em cada chamada (política + conversa). */
  const payloads = () =>
    bodies.map((body) =>
      (body['messages'] as { content: string }[]).map((message) => message.content).join('\n'),
    );
  return { fetch, bodies, payloads };
}

/** `config/safety` de teste: preço do safeguard e limite de US$ 10 na chave. */
export async function seedSafetyConfig(db: Firestore): Promise<void> {
  await db.doc('config/safety').set({
    promptNanoUsdPerMTokens: 70_000_000,
    completionNanoUsdPerMTokens: 200_000_000,
    providerKeyDailyLimitUsd: 10,
  });
}

/** Valores protegidos fictícios de controle. */
export const TEST_PROTECTED_VALUES = ['segredo-hmac-xyz-123', 'projeto-ficticio-42'];
