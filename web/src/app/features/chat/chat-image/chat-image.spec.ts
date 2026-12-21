import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { ChatApi, type GeneratedImageFile } from '../../../core/chat/chat-api';
import { ChatData } from '../../../core/chat/chat-data';
import { buttonByText, query } from '../../../../testing/dom';
import { settle } from '../../../../testing/fake-auth-gateway';
import { ChatImage, OBJECT_URLS } from './chat-image';

const URL = 'data:image/jpeg;base64,/9j/';

function fakeData(source = of<string | null>(URL)) {
  const attachment = vi.fn(() => source);
  return { data: { attachment } as unknown as ChatData, attachment };
}

const GENERATED: GeneratedImageFile = {
  blob: new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }),
  fileName: 'javi-chat-imagem-20261220-1200.png',
};

/** A promessa nasce na chamada: uma rejeição criada antes ficaria sem tratamento. */
function fakeApi(result: () => Promise<GeneratedImageFile> = () => Promise.resolve(GENERATED)) {
  const generatedImage = vi.fn(result);
  return { api: { generatedImage } as unknown as ChatApi, generatedImage };
}

function fakeObjectUrls() {
  return { create: vi.fn(() => 'blob:gerada'), revoke: vi.fn() };
}

async function render(
  inputs: Record<string, unknown>,
  data: ChatData = fakeData().data,
  api: ChatApi = fakeApi().api,
  objectUrls = fakeObjectUrls(),
): Promise<{ root: HTMLElement; update: () => Promise<void>; destroy: () => void }> {
  TestBed.configureTestingModule({
    providers: [
      { provide: ChatData, useValue: data },
      { provide: ChatApi, useValue: api },
      { provide: OBJECT_URLS, useValue: objectUrls },
    ],
  });
  const fixture = TestBed.createComponent(ChatImage);
  for (const [name, value] of Object.entries({ width: 800, height: 600, ...inputs })) {
    fixture.componentRef.setInput(name, value);
  }
  await settle(fixture);
  document.body.append(fixture.nativeElement as HTMLElement);
  return {
    root: fixture.nativeElement as HTMLElement,
    update: () => settle(fixture),
    destroy: () => {
      fixture.destroy();
    },
  };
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
    const dialog = query(root, 'dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Imagem em tamanho real');
    expect(query(dialog, 'img').getAttribute('src')).toBe(URL);
    const close = query(dialog, 'button[aria-label="Fechar imagem"]');
    expect(document.activeElement).toBe(close);

    close.click();
    await update();
    expect(root.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(thumbnail);
  });

  it('Escape fecha o diálogo', async () => {
    const { root, update } = await render({ src: URL });
    query(root, 'button[aria-label="Abrir imagem em tamanho real"]').click();
    await update();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await update();

    expect(root.querySelector('dialog')).toBeNull();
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

describe('ChatImage: imagem gerada (#126)', () => {
  const PROMPT = 'Um gato laranja tomando sol na janela de um apartamento antigo em Lisboa';
  const inputs = { conversationId: 'c1', attachmentId: 'g1', generated: true, prompt: PROMPT };

  it('baixa a imagem pela API (não pelo Firestore) e mostra com alt da descrição e "Gerada por IA"', async () => {
    const { data, attachment } = fakeData();
    const { api, generatedImage } = fakeApi();
    const objectUrls = fakeObjectUrls();
    const { root } = await render({ ...inputs, width: 1024, height: 1024 }, data, api, objectUrls);

    expect(attachment).not.toHaveBeenCalled();
    expect(generatedImage).toHaveBeenCalledWith('c1', 'g1');
    expect(objectUrls.create).toHaveBeenCalledWith(GENERATED.blob);
    const image = query(root, 'img') as HTMLImageElement;
    expect(image.getAttribute('src')).toBe('blob:gerada');
    expect(image.alt).toBe(`Imagem gerada: ${PROMPT}`);
    expect(root.textContent).toContain('Gerada por IA');
  });

  it.each(['', '   '])('sem descrição (%j), o alt é só "Imagem gerada"', async (prompt) => {
    const { root } = await render({ ...inputs, prompt });

    expect((query(root, 'img') as HTMLImageElement).alt).toBe('Imagem gerada');
  });

  it('o alt corta a descrição em 120 caracteres', async () => {
    const { root } = await render({ ...inputs, prompt: 'a'.repeat(200) });

    expect((query(root, 'img') as HTMLImageElement).alt).toBe(`Imagem gerada: ${'a'.repeat(119)}…`);
  });

  it('"Baixar imagem" na bolha e no visualizador salva com o nome da API', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { root, update } = await render(inputs);

    const download = query(root, 'button[data-testid="download-image"]');
    expect(download.textContent.trim()).toBe('Baixar imagem');
    expect(download.className).toContain('min-h-11');
    download.click();
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe(GENERATED.fileName);
    expect(anchor.getAttribute('href')).toBe('blob:gerada');

    query(root, 'button[aria-label="Abrir imagem em tamanho real"]').click();
    await update();
    const dialog = query(root, 'dialog');
    expect(dialog.textContent).toContain('Gerada por IA');
    query(dialog, 'button[data-testid="download-image"]').click();
    expect(click).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });

  it('o visualizador ocupa a tela, tem "Fechar" de 44 px e o Escape devolve o foco à imagem', async () => {
    const { root, update } = await render(inputs);
    const thumbnail = query(root, 'button[aria-label="Abrir imagem em tamanho real"]');
    thumbnail.focus();
    thumbnail.click();
    await update();

    const dialog = query(root, 'dialog');
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.className).toContain('h-dvh');
    expect(dialog.className).toContain('w-dvw');
    const close = query(dialog, 'button[aria-label="Fechar imagem"]');
    expect(close.className).toContain('size-11');
    expect(query(dialog, 'img').getAttribute('alt')).toBe(`Imagem gerada: ${PROMPT}`);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await update();
    expect(root.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(thumbnail);
  });

  describe('visualizador: foco preso e devolvido à miniatura', () => {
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
      const { root, update } = await render(inputs);
      const thumbnail = query(root, 'button[aria-label="Abrir imagem em tamanho real"]');
      thumbnail.focus();
      thumbnail.click();
      await update();
      const dialog = query(root, 'dialog');
      return {
        root,
        update,
        thumbnail,
        download: query(dialog, 'button[data-testid="download-image"]'),
        close: query(dialog, 'button[aria-label="Fechar imagem"]'),
      };
    }

    it('Tab no último ("Fechar") volta ao primeiro ("Baixar imagem"), sem sair do diálogo', async () => {
      const { download, close } = await openViewer();
      expect(document.activeElement).toBe(close);

      const event = tab();

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(download);
    });

    it('Shift+Tab no primeiro ("Baixar imagem") vai ao último ("Fechar")', async () => {
      const { download, close } = await openViewer();
      download.focus();

      const event = tab(true);

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(close);
    });

    it('com o foco fora do diálogo, Tab volta para ele', async () => {
      const { download } = await openViewer();
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();

      const event = tab();

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(download);
      outside.remove();
    });

    it('"Fechar" fecha e devolve o foco à miniatura', async () => {
      const { root, update, thumbnail, close } = await openViewer();

      close.click();
      await update();

      expect(root.querySelector('dialog')).toBeNull();
      expect(document.activeElement).toBe(thumbnail);
    });
  });

  it('indisponível: "Tentar de novo" baixa outra vez e mostra a imagem', async () => {
    const generatedImage = vi
      .fn<() => Promise<GeneratedImageFile>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(GENERATED);
    const { root, update } = await render(inputs, fakeData().data, {
      generatedImage,
    } as unknown as ChatApi);
    await update();
    expect(root.textContent).toContain('Imagem indisponível');

    buttonByText(root, 'Tentar de novo').click();
    await update();

    expect(generatedImage).toHaveBeenCalledTimes(2);
    expect(query(root, 'img').getAttribute('src')).toBe('blob:gerada');
    expect(root.textContent).not.toContain('Imagem indisponível');
  });

  it('falha ao baixar: "Imagem indisponível"; ao destruir, libera a URL do blob', async () => {
    const failed = await render(
      inputs,
      fakeData().data,
      fakeApi(() => Promise.reject(new Error('x'))).api,
    );
    await failed.update();
    expect(failed.root.textContent).toContain('Imagem indisponível');
    failed.destroy();
    TestBed.resetTestingModule();

    const objectUrls = fakeObjectUrls();
    const ok = await render(inputs, fakeData().data, fakeApi().api, objectUrls);
    ok.destroy();
    expect(objectUrls.revoke).toHaveBeenCalledWith('blob:gerada');
  });
});
