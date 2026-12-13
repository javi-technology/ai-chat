import { Component, computed, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { parseMarkdown } from './markdown';

/** Tamanho visual pelo `#` do Markdown, contido na escala do texto da mensagem. */
const HEADING_SIZES: Record<number, string> = {
  1: 'text-xl',
  2: 'text-lg',
  3: 'text-base',
};

/**
 * Markdown de uma resposta do assistente, renderizado só por template.
 *
 * Sem `innerHTML` nem bypass de sanitização: a árvore de `parseMarkdown` só
 * tem nós conhecidos, e todo texto entra por interpolação. O mesmo componente
 * mostra a resposta gravada e a que ainda está chegando: as listas usam
 * `track $index`, então o texto que cresce atualiza os nós já criados.
 */
@Component({
  selector: 'app-markdown-view',
  imports: [NgTemplateOutlet],
  templateUrl: './markdown-view.html',
  host: { class: 'block' },
})
export class MarkdownView {
  readonly text = input.required<string>();

  protected readonly blocks = computed(() => parseMarkdown(this.text()));

  protected codeLabel(lang: string | null): string {
    return lang ? `Bloco de código ${lang}` : 'Bloco de código';
  }

  protected headingSize(depth: number): string {
    return HEADING_SIZES[depth] ?? 'text-sm';
  }
}
