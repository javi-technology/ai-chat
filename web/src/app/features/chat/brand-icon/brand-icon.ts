import { Component, computed, input } from '@angular/core';
import type { Brand } from '@ai-chat/shared';
import { BRAND_ICON_PATHS } from './brand-icons';

/**
 * Ícone da marca (#92): decorativo (`aria-hidden`), sempre ao lado do nome
 * da marca, que é o rótulo acessível. Usa `currentColor`, então segue o texto
 * nos temas claro e escuro.
 */
@Component({
  selector: 'app-brand-icon',
  template: `<svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 24 24"
    fill="currentColor"
    fill-rule="evenodd"
    class="size-full"
    [attr.data-brand]="brand()"
  >
    <path [attr.d]="path()" />
  </svg>`,
  host: { class: 'inline-flex shrink-0' },
})
export class BrandIcon {
  readonly brand = input.required<Brand>();
  protected readonly path = computed(() => BRAND_ICON_PATHS[this.brand()]);
}
