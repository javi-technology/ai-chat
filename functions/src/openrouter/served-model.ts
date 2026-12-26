/** Data da versão que a OpenRouter acrescenta ao slug: `-20261007` ou `-2025-04-14`. */
const VERSION_DATE = /^-(\d{8}|\d{4}-\d{2}-\d{2})$/;

/**
 * O modelo servido (campo `model` da resposta) é o do slug do catálogo (#131)?
 * A resposta pode trazer o slug com a data da versão; qualquer outro sufixo é
 * outro modelo (`gpt-4.1-nano` não é `gpt-4.1`).
 */
export function isServedBy(served: string, openrouterId: string): boolean {
  if (!served.startsWith(openrouterId)) return false;
  const suffix = served.slice(openrouterId.length);
  return suffix === '' || VERSION_DATE.test(suffix);
}
