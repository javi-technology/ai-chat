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
      [tone]="tone()"
      (confirmed)="confirmed = confirmed + 1"
      (cancelled)="cancelled = cancelled + 1"
    >
      <p id="body">Isto não pode ser desfeito.</p>
    </app-confirm-dialog>
  `,
})
class Host {
  readonly busy = signal(false);
  readonly tone = signal<'danger' | 'primary'>('danger');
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

  it('cancela com Escape só uma vez quando o foco está no diálogo', async () => {
    const { host, button } = await render();

    button('Cancelar').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );

    expect(host.cancelled).toBe(1);
  });
});

@Component({
  imports: [ConfirmDialog],
  template: `
    <button type="button" id="opener" (click)="open.set(true)">Apagar</button>
    <button type="button" id="outside">Fora</button>
    @if (open()) {
      <app-confirm-dialog
        title="Apagar?"
        confirmLabel="Apagar de vez"
        [busy]="busy()"
        [tone]="tone()"
        (confirmed)="open.set(false)"
        (cancelled)="open.set(false)"
      >
        <a href="#detalhes" id="link">Detalhes</a>
      </app-confirm-dialog>
    }
  `,
})
class OpenerHost {
  readonly open = signal(false);
  readonly busy = signal(false);
  readonly tone = signal<'danger' | 'primary'>('danger');
}

async function renderOpened() {
  const fixture = TestBed.createComponent(OpenerHost);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const opener = query(root, '#opener') as HTMLButtonElement;
  opener.focus();
  opener.click();
  await fixture.whenStable();
  return { fixture, root, host: fixture.componentInstance, opener };
}

function pressTab(target: Element, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe('ConfirmDialog (foco e teclado)', () => {
  it('ao abrir, põe o foco no Cancelar', async () => {
    const { root } = await renderOpened();

    expect(document.activeElement).toBe(buttonByText(root, 'Cancelar'));
  });

  it('Escape fecha mesmo com o foco fora do diálogo', async () => {
    const { fixture, root, host } = await renderOpened();
    (query(root, '#outside') as HTMLButtonElement).focus();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();

    expect(host.open()).toBe(false);
  });

  it('Tab e Shift+Tab ficam presos no diálogo', async () => {
    const { root } = await renderOpened();
    const link = query(root, '#link');
    const cancel = buttonByText(root, 'Cancelar');
    const confirm = buttonByText(root, 'Apagar de vez');

    confirm.focus();
    const forward = pressTab(confirm);
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(link);

    const backward = pressTab(link, true);
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(confirm);

    // No meio do diálogo, o Tab segue o caminho natural.
    cancel.focus();
    expect(pressTab(cancel).defaultPrevented).toBe(false);

    // Foco fora do diálogo volta para dentro.
    const outside = query(root, '#outside');
    outside.focus();
    expect(pressTab(outside).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(link);
  });

  it('ao fechar, devolve o foco a quem abriu', async () => {
    const { fixture, root, opener } = await renderOpened();

    buttonByText(root, 'Cancelar').click();
    await fixture.whenStable();

    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it('usa a cor de perigo por padrão e a primária quando pedido (#136)', async () => {
    const { root, button, fixture } = await render();
    expect(button('Excluir definitivamente').className).toContain('bg-danger');

    fixture.componentInstance.tone.set('primary');
    await fixture.whenStable();

    const confirm = query(root, '[data-testid="confirm-dialog-confirm"]');
    expect(confirm.className).toContain('bg-primary');
    expect(confirm.className).not.toContain('bg-danger');
  });
});
