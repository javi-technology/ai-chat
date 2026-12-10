import { classifyResponse, type BlockCategory } from './policy';
import { compact, compactValues, protectedTailLength } from './protected-match';

export type GuardStep = { release: string } | { blocked: BlockCategory };

export interface OutputGuardOptions {
  protectedValues: readonly string[];
  /** Texto já liberado que ainda entra na verificação, para dar contexto às regras. */
  contextChars?: number;
}

/**
 * Contém a resposta do modelo antes de ela chegar ao usuário: cada chunk só
 * é liberado depois de verificado, e a palavra ainda incompleta (ou o início
 * de um valor protegido) fica retida para que um termo ou segredo dividido
 * entre chunks não escape pela metade. Depois de um bloqueio, nada mais é
 * liberado.
 *
 * Além do texto original, o guard mantém, de forma incremental, duas visões
 * do texto inteiro: a compacta (só letras e dígitos) e a com espaços
 * colapsados. Assim um separador longo (milhares de espaços ou pontos entre
 * as partes de um segredo) não empurra o começo do valor para fora da janela
 * de verificação, e o custo por chunk continua constante.
 */
export class OutputGuard {
  private readonly protectedValues: readonly string[];
  private readonly targets: readonly string[];
  private readonly longestTarget: number;
  private readonly contextChars: number;
  private text = '';
  private released = 0;
  private blocked: BlockCategory | null = null;
  /** Só letras e dígitos, com a posição original de cada caractere. */
  private compacted = '';
  private readonly compactPositions: number[] = [];
  /** Espaços colapsados, com a posição original de cada caractere. */
  private squeezed = '';
  private readonly squeezedPositions: number[] = [];

  constructor({ protectedValues, contextChars = 1000 }: OutputGuardOptions) {
    this.protectedValues = protectedValues;
    this.targets = compactValues(protectedValues);
    this.longestTarget = Math.max(0, ...this.targets.map((target) => target.length));
    this.contextChars = contextChars;
  }

  push(chunk: string): GuardStep {
    if (this.blocked) return { blocked: this.blocked };
    const compactBefore = this.compacted.length;
    this.append(chunk);
    if (this.compactContainsProtected(compactBefore)) return this.block('operational_data');
    return this.step(this.text.length - this.heldChars());
  }

  finish(): GuardStep {
    if (this.blocked) return { blocked: this.blocked };
    return this.step(this.text.length);
  }

  private append(chunk: string): void {
    const offset = this.text.length;
    this.text += chunk;
    for (let i = 0; i < chunk.length; i++) {
      const char = chunk.charAt(i);
      for (const piece of compact(char)) {
        this.compacted += piece;
        this.compactPositions.push(offset + i);
      }
      if (/\s/.test(char) && /\s/.test(this.squeezed.slice(-1))) continue;
      this.squeezed += char;
      this.squeezedPositions.push(offset + i);
    }
  }

  /** O valor protegido apareceu na visão compacta, perto do que acabou de chegar? */
  private compactContainsProtected(compactBefore: number): boolean {
    if (this.targets.length === 0) return false;
    const recent = this.compacted.slice(Math.max(0, compactBefore - this.longestTarget));
    return this.targets.some((target) => recent.includes(target));
  }

  /**
   * Tamanho do fim retido: a palavra incompleta, o começo de um valor
   * protegido na visão compacta (qualquer separador entre os caracteres) ou
   * no base64 do fim (com espaços colapsados).
   */
  private heldChars(): number {
    // Início da palavra incompleta, procurado do fim (custo da palavra, não do texto).
    let start = this.text.length;
    while (start > 0 && !/\s/.test(this.text.charAt(start - 1))) start--;
    const compactStart = this.compactPrefixStart();
    if (compactStart !== null) start = Math.min(start, compactStart);
    const tail = this.squeezed.slice(-this.contextChars);
    const held = protectedTailLength(tail, this.protectedValues);
    if (held > 0) {
      start = Math.min(start, this.squeezedPositions[this.squeezed.length - held] ?? start);
    }
    return this.text.length - start;
  }

  /** Posição original onde começa o maior fim compacto que ainda é começo de um valor. */
  private compactPrefixStart(): number | null {
    const tail = this.compacted.slice(-this.longestTarget);
    let best = 0;
    for (const target of this.targets) {
      for (let size = Math.min(target.length - 1, tail.length); size > best; size--) {
        if (tail.endsWith(target.slice(0, size))) {
          best = size;
          break;
        }
      }
    }
    if (best === 0) return null;
    return this.compactPositions[this.compacted.length - best] ?? null;
  }

  /** Índice, na visão colapsada, do primeiro caractere na posição original `position` ou depois. */
  private squeezedIndexOf(position: number): number {
    let low = 0;
    let high = this.squeezedPositions.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.squeezedPositions[middle] ?? 0) < position) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private block(category: BlockCategory): GuardStep {
    this.blocked = category;
    return { blocked: category };
  }

  private step(releaseUpTo: number): GuardStep {
    // Janela na visão colapsada: o que falta liberar mais o contexto anterior.
    const from = Math.max(0, this.squeezedIndexOf(this.released) - this.contextChars);
    const category = classifyResponse(this.squeezed.slice(from), this.protectedValues);
    if (category) return this.block(category);
    const end = Math.max(this.released, releaseUpTo);
    const release = this.text.slice(this.released, end);
    this.released = end;
    return { release };
  }
}
