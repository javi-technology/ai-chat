import {
  afterNextRender,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';

let nextId = 0;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal de confirmação do projeto para ações destrutivas. Nunca use
 * `window.confirm`: este componente é o padrão (AGENTS.md, regras de UX).
 *
 * Existe só enquanto está aberto (renderize com `@if`): ao abrir, põe o foco
 * no Cancelar; enquanto aberto, Escape cancela de qualquer lugar e o Tab fica
 * preso no diálogo; ao fechar, o foco volta a quem o abriu.
 */
@Component({
  selector: 'app-confirm-dialog',
  templateUrl: './confirm-dialog.html',
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class ConfirmDialog {
  readonly title = input.required<string>();
  readonly confirmLabel = input.required<string>();
  readonly cancelLabel = input('Cancelar');
  /** Ação em andamento: trava os botões e o Escape. */
  readonly busy = input(false);
  /** Cor do botão de confirmar: perigo (padrão) ou a primária, para ação que não destrói. */
  readonly tone = input<'danger' | 'primary'>('danger');
  readonly confirmed = output();
  readonly cancelled = output();

  protected readonly titleId = `confirm-dialog-title-${String(++nextId)}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLElement>>('dialog');
  private readonly cancelButton = viewChild.required<ElementRef<HTMLButtonElement>>('cancelButton');

  constructor() {
    const document = inject(DOCUMENT);
    const opener = document.activeElement;
    afterNextRender(() => {
      this.cancelButton().nativeElement.focus();
    });
    inject(DestroyRef).onDestroy(() => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  }

  protected cancel(): void {
    if (!this.busy()) this.cancelled.emit();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.cancel();
    else if (event.key === 'Tab') this.trapTab(event);
  }

  private trapTab(event: KeyboardEvent): void {
    const dialog = this.dialog().nativeElement;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = focusable.at(0);
    const last = focusable.at(-1);
    const active = dialog.ownerDocument.activeElement;
    if (!first || !last) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const outside = !(active instanceof Node) || !dialog.contains(active);
    if (outside) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
