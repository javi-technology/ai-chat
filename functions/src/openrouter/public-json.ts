/** Resultado de um `GET` público da OpenRouter, antes de validar o formato. */
export type PublicJsonResult =
  | { kind: 'ok'; body: unknown }
  | { kind: 'failed'; reason: 'network' | 'timeout' | 'invalid_payload' }
  | { kind: 'failed'; reason: 'http'; status: number };

/**
 * `GET` sem chave em endpoint público da OpenRouter, com prazo que cobre
 * também a leitura do corpo. Rede, prazo, HTTP fora de 2xx e corpo que não é
 * JSON viram `failed`; o formato fica com quem chama.
 */
export async function getPublicJson(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<PublicJsonResult> {
  // `setTimeout` em vez de `AbortSignal.timeout`: o prazo também cobre a
  // leitura do corpo e é controlável pelos fake timers dos testes.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetchFn(url, { signal: controller.signal });
    if (!response.ok) return { kind: 'failed', reason: 'http', status: response.status };
    return { kind: 'ok', body: await response.json() };
  } catch (error) {
    if (controller.signal.aborted) return { kind: 'failed', reason: 'timeout' };
    if (error instanceof SyntaxError) return { kind: 'failed', reason: 'invalid_payload' };
    return { kind: 'failed', reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}
