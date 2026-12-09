import { classifyResponse, type BlockCategory } from './policy';

export type GuardStep = { release: string } | { blocked: BlockCategory };

export interface OutputGuardOptions {
  protectedValues: readonly string[];
  /** Caracteres retidos no fim até a próxima verificação; nunca menos que o maior valor protegido. */
  holdbackChars?: number;
  /** Texto já liberado que ainda entra na verificação, para dar contexto às regras. */
  contextChars?: number;
}

/**
 * Contém a resposta do modelo antes de ela chegar ao usuário: cada chunk só
 * é liberado depois de verificado, e o final fica retido para que um termo ou
 * segredo dividido entre chunks não escape pela metade. Depois de um
 * bloqueio, nada mais é liberado.
 */
export class OutputGuard {
  private readonly protectedValues: readonly string[];
  private readonly holdbackChars: number;
  private readonly contextChars: number;
  private text = '';
  private released = 0;
  private blocked: BlockCategory | null = null;

  constructor({ protectedValues, holdbackChars = 256, contextChars = 1000 }: OutputGuardOptions) {
    this.protectedValues = protectedValues;
    const longest = Math.max(0, ...protectedValues.map((value) => value.length));
    this.holdbackChars = Math.max(holdbackChars, longest);
    this.contextChars = contextChars;
  }

  push(chunk: string): GuardStep {
    if (this.blocked) return { blocked: this.blocked };
    this.text += chunk;
    return this.step(this.text.length - this.holdbackChars);
  }

  finish(): GuardStep {
    if (this.blocked) return { blocked: this.blocked };
    return this.step(this.text.length);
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
