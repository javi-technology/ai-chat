import { Component, input, output } from '@angular/core';

let nextId = 0;

/**
 * Modal de confirmação do projeto para ações destrutivas. Nunca use
 * `window.confirm`: este componente é o padrão (AGENTS.md, regras de UX).
 */
@Component({
  selector: 'app-confirm-dialog',
  templateUrl: './confirm-dialog.html',
})
export class ConfirmDialog {
  readonly title = input.required<string>();
  readonly confirmLabel = input.required<string>();
  readonly cancelLabel = input('Cancelar');
  /** Ação em andamento: trava os botões e o Escape. */
  readonly busy = input(false);
  readonly confirmed = output();
  readonly cancelled = output();

  protected readonly titleId = `confirm-dialog-title-${String(++nextId)}`;

  protected cancel(): void {
    if (!this.busy()) this.cancelled.emit();
  }
}
