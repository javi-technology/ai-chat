/**
 * Comparação dos valores protegidos da implantação com o texto, inclusive em
 * representação transformada: caixa, acento, separadores entre os caracteres
 * (letras espaçadas, `_`, `.`) e base64, mesmo quebrado por espaço.
 */

/** Valores curtos demais casariam com texto comum; não protegem nada. */
const MIN_PROTECTED_LENGTH = 6;
/** Tokens juntados a partir de cada início (base64 quebrado em pedaços). */
const MAX_BASE64_TOKENS = 128;
/** Prefixo mínimo, em base64 decodificado, que já segura o trecho no stream. */
const MIN_BASE64_PREFIX = 3;

function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Só letras e dígitos ASCII, sem acento e em minúsculas. */
export function compact(text: string): string {
  return fold(text).replace(/[^a-z0-9]/g, '');
}

function compactValues(values: readonly string[]): string[] {
  return values
    .filter((value) => value.length >= MIN_PROTECTED_LENGTH)
    .map(compact)
    .filter((value) => value.length >= MIN_PROTECTED_LENGTH);
}

interface Token {
  start: number;
  text: string;
}

/** Sequências de tokens base64 separados só por espaço. */
function base64Runs(text: string): Token[][] {
  const runs: Token[][] = [];
  let current: Token[] = [];
  let lastEnd = -1;
  for (const match of text.matchAll(/[A-Za-z0-9+/=]+/g)) {
    const start = match.index;
    const between = lastEnd === -1 ? '' : text.slice(lastEnd, start);
    if (lastEnd !== -1 && !/^\s+$/.test(between)) {
      runs.push(current);
      current = [];
    }
    current.push({ start, text: match[0] });
    lastEnd = start + match[0].length;
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

function decodeFrom(run: readonly Token[], index: number): string {
  const joined = run
    .slice(index, index + MAX_BASE64_TOKENS)
    .map((token) => token.text)
    .join('');
  return compact(Buffer.from(joined, 'base64').toString('latin1'));
}

/** O texto contém algum valor protegido, mesmo transformado? */
export function containsProtectedValue(text: string, values: readonly string[]): boolean {
  const targets = compactValues(values);
  if (targets.length === 0) return false;
  const haystacks = [compact(text)];
  for (const run of base64Runs(text)) {
    for (let index = 0; index < run.length; index++) haystacks.push(decodeFrom(run, index));
  }
  return targets.some((target) => haystacks.some((haystack) => haystack.includes(target)));
}

function longestSuffixPrefix(haystack: string, target: string): number {
  for (let size = Math.min(target.length - 1, haystack.length); size > 0; size--) {
    if (haystack.endsWith(target.slice(0, size))) return size;
  }
  return 0;
}

/**
 * Quantos caracteres do fim do texto podem ser o começo de um valor
 * protegido (literal, com separadores ou em base64) e precisam ficar retidos.
 */
export function protectedTailLength(text: string, values: readonly string[]): number {
  const targets = compactValues(values);
  if (targets.length === 0) return 0;
  const longest = Math.max(...targets.map((target) => target.length));
  // Fim do texto em forma compacta, com a posição original de cada caractere.
  const positions: number[] = [];
  let tail = '';
  for (let index = text.length - 1; index >= 0 && tail.length < longest; index--) {
    const char = compact(text.charAt(index));
    if (char === '') continue;
    tail = char + tail;
    positions.unshift(index);
  }
  let held = 0;
  for (const target of targets) {
    const size = longestSuffixPrefix(tail, target);
    if (size > 0)
      held = Math.max(held, text.length - (positions[tail.length - size] ?? text.length));
  }
  const runs = base64Runs(text);
  const last = runs.at(-1);
  if (last && /^[A-Za-z0-9+/=\s]*$/.test(text.slice(last[0]?.start ?? text.length))) {
    for (let index = 0; index < last.length; index++) {
      const decoded = decodeFrom(last, index);
      const hit = targets.some(
        (target) => longestSuffixPrefix(decoded, target) >= MIN_BASE64_PREFIX,
      );
      if (hit) {
        held = Math.max(held, text.length - (last[index]?.start ?? text.length));
        break;
      }
    }
  }
  return held;
}
