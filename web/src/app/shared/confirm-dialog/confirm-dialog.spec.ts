import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { buttonByText, query } from '../../../testing/dom';
import { ConfirmDialog } from './confirm-dialog';

@Component({
  imports: [ConfirmDialog],
  template: `
    <app-confirm-dialog
      title="Excluir conta?"
      confirmLabel="Excluir definitivamente"
      [busy]="busy()"
      (confirmed)="confirmed = confirmed + 1"
      (cancelled)="cancelled = cancelled + 1"
    >
      <p id="body">Isto não pode ser desfeito.</p>
    </app-confirm-dialog>
  `,
})
class Host {
  readonly busy = signal(false);
  confirmed = 0;
  cancelled = 0;
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const button = (label: string) => buttonByText(root, label);
  return { fixture, root, host: fixture.componentInstance, button };
}

describe('ConfirmDialog', () => {
  it('mostra um diálogo modal acessível com título e conteúdo', async () => {
    const { root } = await render();
    const dialog = query(root, '[role="dialog"]');

    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(root.querySelector('h2')?.textContent.trim()).toBe('Excluir conta?');
    expect(dialog.getAttribute('aria-labelledby')).toBe(root.querySelector('h2')?.id);
    expect(root.querySelector('#body')?.textContent).toContain('não pode ser desfeito');
  });

  it('emite confirmed e cancelled pelos botões', async () => {
    const { host, button } = await render();

    button('Excluir definitivamente').click();
    button('Cancelar').click();

    expect(host.confirmed).toBe(1);
    expect(host.cancelled).toBe(1);
  });

  it('cancela com Escape', async () => {
    const { host, root } = await render();

    query(root, '[role="dialog"]').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );

    expect(host.cancelled).toBe(1);
  });

  it('desabilita os botões e ignora Escape enquanto a ação está em andamento', async () => {
    const { fixture, host, root, button } = await render();
    host.busy.set(true);
    await fixture.whenStable();

    query(root, '[role="dialog"]').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );

    expect(button('Excluir definitivamente').disabled).toBe(true);
    expect(button('Cancelar').disabled).toBe(true);
    expect(host.cancelled).toBe(0);
  });
});
