import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { ChatData } from '../../../core/chat/chat-data';
import { query } from '../../../../testing/dom';
import { settle } from '../../../../testing/fake-auth-gateway';
import { ChatImage } from './chat-image';

const URL = 'data:image/jpeg;base64,/9j/';

function fakeData(source = of<string | null>(URL)) {
  const attachment = vi.fn(() => source);
  return { data: { attachment } as unknown as ChatData, attachment };
}

async function render(
  inputs: Record<string, unknown>,
  data: ChatData = fakeData().data,
): Promise<{ root: HTMLElement; update: () => Promise<void> }> {
  TestBed.configureTestingModule({ providers: [{ provide: ChatData, useValue: data }] });
  const fixture = TestBed.createComponent(ChatImage);
  for (const [name, value] of Object.entries({ width: 800, height: 600, ...inputs })) {
    fixture.componentRef.setInput(name, value);
  }
  await settle(fixture);
  document.body.append(fixture.nativeElement as HTMLElement);
  return { root: fixture.nativeElement as HTMLElement, update: () => settle(fixture) };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('ChatImage', () => {
  it('carrega o anexo da conversa e mostra a miniatura com texto alternativo', async () => {
    const { data, attachment } = fakeData();
    const { root } = await render({ conversationId: 'c1', attachmentId: 'a1' }, data);

    expect(attachment).toHaveBeenCalledWith('c1', 'a1');
    const image = query(root, 'img') as HTMLImageElement;
    expect(image.getAttribute('src')).toBe(URL);
    expect(image.alt).toBe('Imagem anexada');
    // Medidas reais no atributo: o navegador reserva o espaço sem pular o layout.
    expect(image.getAttribute('width')).toBe('800');
    expect(image.getAttribute('height')).toBe('600');
  });

  it('com src direto (prévia do envio), não lê o Firestore', async () => {
    const { data, attachment } = fakeData();
    const { root } = await render({ src: URL }, data);

    expect(attachment).not.toHaveBeenCalled();
    expect(query(root, 'img').getAttribute('src')).toBe(URL);
  });

  it('enquanto carrega e quando o anexo falta, diz em texto', async () => {
    const source = new Subject<string | null>();
    const { root, update } = await render(
      { conversationId: 'c1', attachmentId: 'a1' },
      fakeData(source).data,
    );
    expect(root.textContent).toContain('Carregando imagem…');

    source.next(null);
    await update();
    expect(root.textContent).toContain('Imagem indisponível');
    expect(root.querySelector('img')).toBeNull();
  });

  it('abre a imagem em tamanho real num diálogo e fecha pelo botão, devolvendo o foco', async () => {
    const { root, update } = await render({ src: URL });
    const thumbnail = query(root, 'button[aria-label="Abrir imagem em tamanho real"]');

    thumbnail.focus();
    thumbnail.click();
    await update();
    const dialog = query(root, '[role="dialog"]');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Imagem em tamanho real');
    expect(query(dialog, 'img').getAttribute('src')).toBe(URL);
    const close = query(dialog, 'button[aria-label="Fechar imagem"]');
    expect(document.activeElement).toBe(close);

    close.click();
    await update();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(thumbnail);
  });

  it('Escape fecha o diálogo', async () => {
    const { root, update } = await render({ src: URL });
    query(root, 'button[aria-label="Abrir imagem em tamanho real"]').click();
    await update();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await update();

    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  describe('foco preso no visualizador', () => {
    function tab(shiftKey = false): KeyboardEvent {
      const event = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      (document.activeElement ?? document.body).dispatchEvent(event);
      return event;
    }

    async function openViewer() {
      const { root, update } = await render({ src: URL });
      query(root, 'button[aria-label="Abrir imagem em tamanho real"]').click();
      await update();
      return { root, close: query(root, 'button[aria-label="Fechar imagem"]') };
    }

    it.each([false, true])('Tab (shift: %s) não sai do diálogo', async (shiftKey) => {
      const { close } = await openViewer();
      expect(document.activeElement).toBe(close);

      const event = tab(shiftKey);

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(close);
    });

    it('com o foco fora do diálogo, Tab volta para ele', async () => {
      const { close } = await openViewer();
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();

      const event = tab();

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(close);
    });

    it('fechado, Tab segue o padrão da página', async () => {
      await render({ src: URL });

      expect(tab().defaultPrevented).toBe(false);
    });
  });
});
