/** Geradores de Markdown profundo para os testes de limite. */

/** Lista com `levels` níveis, um item por nível (`n0`, `n1`…). */
export function nestedList(levels: number): string {
  return Array.from({ length: levels }, (_, i) => `${'  '.repeat(i)}- n${String(i)}`).join('\n');
}

/** Itálico aninhado `levels` vezes em volta de `x`. */
export function nestedEm(levels: number): string {
  return `${'_a '.repeat(levels)}x${'_'.repeat(levels)}`;
}
