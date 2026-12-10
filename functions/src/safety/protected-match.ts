/**
 * Comparação dos valores protegidos da implantação com o texto, inclusive em
 * representação transformada: caixa, acento, separadores entre os caracteres
 * (letras espaçadas, `_`, `.`) e base64, mesmo quebrado por espaço.
 */

/** Valores curtos demais casariam com texto comum; não protegem nada. */
const MIN_PROTECTED_LENGTH = 6;
function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Só letras e dígitos ASCII, sem acento e em minúsculas. */
export function compact(text: string): string {
  return fold(text).replace(/[^a-z0-9]/g, '');
}

export function compactValues(values: readonly string[]): string[] {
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

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function joinRun(run: readonly Token[]): string {
  return run.map((token) => token.text.replace(/=/g, '')).join('');
}

/**
 * Decodifica o base64 nos quatro alinhamentos de caractere: qualquer trecho
 * codificado que comece em algum ponto da sequência sai certo em um deles,
 * mesmo com texto comum antes. Custo linear, não por token.
 */
function decodedAlignments(joined: string): string[] {
  const decoded: string[] = [];
  for (let offset = 0; offset < 4 && offset < joined.length; offset++) {
    decoded.push(compact(Buffer.from(joined.slice(offset), 'base64').toString('latin1')));
  }
  return decoded;
}

/** O texto contém algum valor protegido, mesmo transformado? */
export function containsProtectedValue(text: string, values: readonly string[]): boolean {
  const targets = compactValues(values);
  if (targets.length === 0) return false;
  const haystacks = [compact(text)];
  for (const run of base64Runs(text)) haystacks.push(...decodedAlignments(joinRun(run)));
  return targets.some((target) => haystacks.some((haystack) => haystack.includes(target)));
}

interface Base64Pattern {
  /** Bits do valor que completam o caractere parcial antes de `chars` (0, 2 ou 4). */
  lead: string;
  /** Caracteres base64 formados só por bits do valor, em ordem. */
  chars: string;
  /** Posições (1-based) em `chars` de cada caractere, para achar candidatos rápido. */
  ends: Map<string, number[]>;
}

/**
 * Como o valor aparece em base64 conforme o bit em que começa dentro de um
 * caractere (0, 2 ou 4 bits já ocupados por texto anterior), para o valor
 * como foi dado e em minúsculas e maiúsculas.
 */
function base64Patterns(values: readonly string[]): Base64Pattern[] {
  const patterns: Base64Pattern[] = [];
  const variants = values
    .filter((value) => value.length >= MIN_PROTECTED_LENGTH)
    .flatMap((value) => [value, value.toLowerCase(), value.toUpperCase()]);
  for (const value of new Set(variants)) {
    const bits = [...Buffer.from(value, 'utf8')]
      .map((byte) => byte.toString(2).padStart(8, '0'))
      .join('');
    for (const used of [0, 2, 4]) {
      const lead = bits.slice(0, (6 - used) % 6);
      let chars = '';
      for (let at = lead.length; at + 6 <= bits.length; at += 6) {
        chars += BASE64_ALPHABET.charAt(parseInt(bits.slice(at, at + 6), 2));
      }
      const ends = new Map<string, number[]>();
      for (let i = 0; i < chars.length; i++) {
        const list = ends.get(chars.charAt(i)) ?? [];
        list.push(i + 1);
        ends.set(chars.charAt(i), list);
      }
      patterns.push({ lead, chars, ends });
    }
  }
  return patterns;
}

/** Os bits finais do caractere base64 batem com `lead`? */
function endsWithBits(char: string, lead: string): boolean {
  const value = BASE64_ALPHABET.indexOf(char);
  if (value < 0) return false;
  return value.toString(2).padStart(6, '0').endsWith(lead);
}

/**
 * Quantos caracteres do fim de `joined` podem ser o começo do valor em
 * base64, em qualquer alinhamento, inclusive depois de texto anterior
 * codificado junto: nem um bit do valor sai antes da verificação.
 */
function base64PrefixLength(joined: string, patterns: readonly Base64Pattern[]): number {
  const last = joined.charAt(joined.length - 1);
  let held = 0;
  for (const { lead, chars, ends } of patterns) {
    // k caracteres inteiros do valor no fim, mais o parcial antes deles (se houver).
    const candidates = [...(ends.get(last) ?? []), ...(lead === '' ? [] : [0])];
    for (const k of candidates) {
      if (k > joined.length - (lead === '' ? 0 : 1)) continue;
      if (!joined.endsWith(chars.slice(0, k))) continue;
      if (lead !== '' && !endsWithBits(joined.charAt(joined.length - k - 1), lead)) continue;
      if (lead === '' && k === 0) continue;
      held = Math.max(held, k + (lead === '' ? 0 : 1));
    }
  }
  return held;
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
    const joined = joinRun(last);
    const size = base64PrefixLength(joined, base64Patterns(values));
    if (size > 0) {
      // Caractere `joined.length - size` → token que o contém.
      let remaining = joined.length - size;
      for (const token of last) {
        const length = token.text.replace(/=/g, '').length;
        if (remaining < length) {
          held = Math.max(held, text.length - token.start);
          break;
        }
        remaining -= length;
      }
    }
  }
  return held;
}
