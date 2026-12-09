import { classifyResponse, type BlockCategory } from './policy';
import { protectedTailLength } from './protected-match';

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
 */
export class OutputGuard {
  private readonly protectedValues: readonly string[];
  private readonly contextChars: number;
  private text = '';
  private released = 0;
  private blocked: BlockCategory | null = null;

  constructor({ protectedValues, contextChars = 1000 }: OutputGuardOptions) {
    this.protectedValues = protectedValues;
    this.contextChars = contextChars;
  }

  push(chunk: string): GuardStep {
    if (this.blocked) return { blocked: this.blocked };
    this.text += chunk;
    return this.step(this.text.length - this.heldChars());
  }

  finish(): GuardStep {
    if (this.blocked) return { blocked: this.blocked };
    return this.step(this.text.length);
  }

  /**
   * Tamanho do fim retido: a palavra incompleta ou o que ainda pode ser o
   * começo de um valor protegido (literal, com separadores ou em base64).
   */
  private heldChars(): number {
    const lastSpace = this.text.search(/\s\S*$/);
    const partialWord = lastSpace === -1 ? this.text.length : this.text.length - lastSpace - 1;
    // Só o fim recente importa: mantém cada chunk em custo constante.
    const tail = this.text.slice(-this.contextChars);
    return Math.max(partialWord, protectedTailLength(tail, this.protectedValues));
  }

  private step(releaseUpTo: number): GuardStep {
    const window = this.text.slice(Math.max(0, this.released - this.contextChars));
    this.blocked = classifyResponse(window, this.protectedValues);
    if (this.blocked) return { blocked: this.blocked };
    const end = Math.max(this.released, releaseUpTo);
    const release = this.text.slice(this.released, end);
    this.released = end;
    return { release };
  }
}
