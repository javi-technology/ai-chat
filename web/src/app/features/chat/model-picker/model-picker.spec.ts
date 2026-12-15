import { Component, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import type { CatalogModel, FreeModelsReason } from '@ai-chat/shared';
import { query, required } from '../../../../testing/dom';
import { ModelPicker } from './model-picker';

const MODELS: CatalogModel[] = [
  {
    id: 'm1',
    brand: 'claude',
    indicativeMicropoints: 350_000,
    contextTokens: 100,
    acceptsImages: false,
  },
  {
    id: 'm0',
    brand: 'gpt',
    indicativeMicropoints: 100_000,
    contextTokens: 8000,
    acceptsImages: false,
  },
  {
    id: 'g1',
    brand: 'gemini',
    indicativeMicropoints: 20_000_000,
    contextTokens: 8000,
    acceptsImages: true,
  },
];

@Component({
  imports: [ModelPicker, ReactiveFormsModule],
  template: `
    <app-model-picker [models]="models()" [freeModels]="freeModels()" [formControl]="model" />
    <button type="button" id="outside">fora</button>
  `,
})
class Host {
  readonly models = signal(MODELS);
  readonly freeModels = signal<FreeModelsReason | null>(null);
  readonly model = new FormControl('m1', { nonNullable: true });
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  const root = fixture.nativeElement as HTMLElement;
  const combobox = query(root, '[role="combobox"]');
  const listbox = () => root.querySelector<HTMLElement>('[role="listbox"]');
  const options = () => Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
  const option = (name: string) =>
    required(
      options().find((o) => o.textContent.includes(name)),
      `opção ${name}`,
    );
  const active = () => {
    const id = combobox.getAttribute('aria-activedescendant');
    return id === null ? null : root.querySelector<HTMLElement>(`#${id}`);
  };
  const key = async (k: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
      key: k,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    combobox.dispatchEvent(event);
    await fixture.whenStable();
    return event;
  };
  const picker = () =>
    fixture.debugElement.query(By.directive(ModelPicker)).componentInstance as ModelPicker;
  const update = () => fixture.whenStable();
  return {
    fixture,
    root,
    host: fixture.componentInstance,
    combobox,
    listbox,
    options,
    option,
    active,
    key,
    picker,
    update,
  };
}

describe('ModelPicker', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('é um combobox rotulado "Modelo" que mostra a marca escolhida, fechado', async () => {
    const { root, combobox, listbox } = await render();

    expect(combobox.tagName).toBe('BUTTON');
    expect(combobox.getAttribute('aria-haspopup')).toBe('listbox');
    expect(combobox.getAttribute('aria-expanded')).toBe('false');
    // O nome acessível é "Modelo" seguido do modelo escolhido.
    const [labelId, valueId, ...rest] = required(combobox.getAttribute('aria-labelledby')).split(
      ' ',
    );
    expect(rest).toEqual([]);
    expect(root.querySelector(`#${required(labelId)}`)?.textContent.trim()).toBe('Modelo');
    expect(root.querySelector(`#${required(valueId)}`)?.textContent.trim()).toBe('Claude');
    expect(combobox.contains(root.querySelector(`#${required(valueId)}`))).toBe(true);
    expect(listbox()).toBeNull();
  });

  it('a lista é rotulada só por "Modelo"', async () => {
    const { root, combobox, listbox, update } = await render();
    combobox.click();
    await update();

    const labelId = required(required(listbox()).getAttribute('aria-labelledby'));
    expect(labelId).not.toContain(' ');
    expect(root.querySelector(`#${labelId}`)?.textContent.trim()).toBe('Modelo');
  });

  it('abre a lista com uma opção por marca, com o escolhido marcado e o custo indicativo (#92)', async () => {
    const { root, combobox, listbox, options, option, update } = await render();

    combobox.click();
    await update();

    const list = required(listbox());
    expect(combobox.getAttribute('aria-expanded')).toBe('true');
    expect(combobox.getAttribute('aria-controls')).toBe(list.id);
    expect(list.querySelectorAll('[role="group"]')).toHaveLength(0);
    expect(
      options().map((o) => o.querySelector('[data-testid="brand-name"]')?.textContent.trim()),
    ).toEqual(['Claude', 'GPT', 'Gemini']);
    expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    // Não há opção travada: todas as marcas do plano podem ser escolhidas.
    for (const o of options()) expect(o.hasAttribute('aria-disabled')).toBe(false);
    // Custo indicativo de cada marca, como na linha do compositor.
    expect(option('GPT').textContent).toContain('~0,1 ponto');
    expect(root.textContent).not.toMatch(/m0|m1|g1/);
  });

  it('cada opção e o botão mostram o ícone da marca, decorativo, com o nome como rótulo (#92)', async () => {
    const { combobox, options, update } = await render();
    const icon = (el: Element) => required(el.querySelector('svg[data-brand]'));

    expect(icon(combobox).getAttribute('data-brand')).toBe('claude');
    combobox.click();
    await update();

    expect(options().map((o) => icon(o).getAttribute('data-brand'))).toEqual([
      'claude',
      'gpt',
      'gemini',
    ]);
    for (const el of [combobox, ...options()]) {
      expect(icon(el).getAttribute('aria-hidden')).toBe('true');
      expect(icon(el).getAttribute('focusable')).toBe('false');
      // O SVG herda a cor do texto: funciona nos temas claro e escuro.
      expect(icon(el).getAttribute('fill')).toBe('currentColor');
      expect(icon(el).querySelector('title')).toBeNull();
    }
  });

  it('com só a cota do Free, avisa na lista e no nome acessível do botão (#92)', async () => {
    const { root, host, combobox, listbox, update } = await render();
    expect(root.textContent).not.toContain('cota diária do Free');

    host.freeModels.set('free_quota');
    await update();
    const describedBy = required(combobox.getAttribute('aria-describedby'));
    expect(root.querySelector(`#${describedBy}`)?.textContent).toContain(
      'Usando a cota diária do Free',
    );
    combobox.click();
    await update();
    // Visível com a lista aberta; o leitor de tela já ouviu pelo botão.
    const note = query(root, '[data-testid="free-quota-note"]');
    expect(note.textContent).toContain('cota diária do Free');
    expect(note.getAttribute('aria-hidden')).toBe('true');
    expect(required(listbox()).contains(note)).toBe(false);
  });

  it('com a sobra paga nos modelos do Free, avisa na lista e no nome acessível do botão (#92)', async () => {
    const { root, host, combobox, update } = await render();

    host.freeModels.set('paid_leftover');
    await update();
    const describedBy = required(combobox.getAttribute('aria-describedby'));
    expect(root.querySelector(`#${describedBy}`)?.textContent).toContain(
      'Usando os modelos do Free com o saldo restante',
    );
    combobox.click();
    await update();
    const note = query(root, '[data-testid="free-quota-note"]');
    expect(note.textContent).toContain('Saldo abaixo dos modelos do plano: usando os do Free.');
    expect(root.textContent).not.toContain('cota diária do Free');
  });

  it('escolhe com clique, fecha e devolve o foco ao combobox', async () => {
    const { host, combobox, listbox, option, update } = await render();

    combobox.click();
    await update();
    option('GPT').click();
    await update();

    expect(host.model.value).toBe('m0');
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(combobox);
    expect(combobox.textContent).toContain('GPT');
  });

  it('o foco fica no combobox: lista e opções fora da ordem do Tab e sem tratar teclas', async () => {
    const { host, combobox, listbox, options, option, update } = await render();
    combobox.focus();
    combobox.click();
    await update();

    // A lista rola: sem tabindex="-1", o Chromium a põe na ordem do Tab
    // (contêiner rolável focável) e o Tab com a lista aberta cairia nela,
    // que some em seguida. As opções não recebem tabindex.
    expect(required(listbox()).getAttribute('tabindex')).toBe('-1');
    for (const o of options()) expect(o.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).toBe(combobox);
    expect(combobox.getAttribute('aria-activedescendant')).toBe(option('Claude').id);

    // Só o combobox trata o teclado; a opção não escolhe sozinha.
    option('GPT').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await update();
    expect(host.model.value).toBe('m1');
  });

  it('o mouse destaca a opção ao entrar nela; o toque não', async () => {
    const { combobox, active, option, update } = await render();
    combobox.click();
    await update();
    const pointer = (target: HTMLElement, type: string, pointerType: string) => {
      target.dispatchEvent(new PointerEvent(type, { pointerType }));
      return update();
    };

    await pointer(option('GPT'), 'pointerenter', 'touch');
    expect(active()?.textContent).toContain('Claude');
    await pointer(option('GPT'), 'pointermove', 'mouse');
    expect(active()?.textContent).toContain('Claude');
    await pointer(option('GPT'), 'pointerenter', 'mouse');
    expect(active()?.textContent).toContain('GPT');
  });

  it('rola só a lista até a opção ativa, pelo teclado, sem scrollIntoView (#92, Lupa)', async () => {
    // O scrollIntoView rolaria também o contêiner da página na horizontal.
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    // Lista de 100 px no topo da tela; opções de 60 px empilhadas.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const list = this.closest<HTMLElement>('[role="listbox"]');
        if (this.getAttribute('role') === 'listbox') return new DOMRect(0, 0, 288, 100);
        if (this.getAttribute('role') === 'option' && list) {
          const index = Array.from(list.querySelectorAll('[role="option"]')).indexOf(this);
          return new DOMRect(0, index * 60 - list.scrollTop, 288, 60);
        }
        return new DOMRect();
      });
    try {
      const { combobox, option, listbox, key, update } = await render();
      combobox.click();
      await update();
      const list = required(listbox());
      expect(list.scrollTop).toBe(0);

      option('Gemini').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      await update();
      expect(list.scrollTop).toBe(0);

      // O ponteiro deixou o Gemini ativo; o teclado volta ao início e vai ao fim.
      await key('Home');
      expect(list.scrollTop).toBe(0);
      await key('End');
      expect(list.scrollTop).toBe(80);
      await key('Home');
      expect(list.scrollTop).toBe(0);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it.each([
    [320, 73, '-57px'],
    [360, 73, '-17px'],
    [1440, 368, '0px'],
  ])(
    'a %i px, com o botão em %i, o painel fica inteiro na tela (left %s) (#92, Lupa)',
    async (viewportWidth, anchorLeft, left) => {
      const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(viewportWidth);
      try {
        const { root, combobox, listbox, update } = await render();
        const host = required(root.querySelector<HTMLElement>('app-model-picker'));
        vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(
          new DOMRect(anchorLeft, 600, 122, 44),
        );

        combobox.click();
        await update();

        const panel = required(required(listbox()).parentElement);
        expect(panel.style.left).toBe(left);
        expect(panel.style.width).toBe('288px');
        // Sem largura fixa que estoure a tela, mesmo antes do cálculo.
        expect(panel.classList).not.toContain('w-72');
        expect(panel.classList).toContain('max-w-[calc(100vw-2rem)]');
      } finally {
        width.mockRestore();
      }
    },
  );

  it('navega pelo teclado: setas, Home, End, Enter e Escape', async () => {
    const { host, combobox, listbox, active, key } = await render();

    await key('ArrowDown');
    expect(listbox()).not.toBeNull();
    // Abre no escolhido.
    expect(active()?.textContent).toContain('Claude');

    await key('ArrowDown');
    expect(active()?.textContent).toContain('GPT');
    await key('End');
    expect(active()?.textContent).toContain('Gemini');
    await key('ArrowDown');
    expect(active()?.textContent).toContain('Gemini');
    await key('Enter');
    expect(host.model.value).toBe('g1');
    expect(listbox()).toBeNull();

    await key('Home');
    expect(active()?.textContent).toContain('Claude');
    await key('ArrowDown');
    await key('ArrowUp');
    await key('ArrowDown');
    await key('Enter');
    expect(host.model.value).toBe('m0');
    expect(listbox()).toBeNull();
    expect(combobox.hasAttribute('aria-activedescendant')).toBe(false);

    await key(' ');
    expect(active()?.textContent).toContain('GPT');
    await key('ArrowUp');
    await key('Escape');
    expect(listbox()).toBeNull();
    expect(host.model.value).toBe('m0');
  });

  it('Escape fechando a lista não chega a quem está fora (ex.: painel de conversas)', async () => {
    const { root, key, combobox, update } = await render();
    const outer = vi.fn();
    root.addEventListener('keydown', outer);

    combobox.click();
    await update();
    await key('Escape');
    expect(outer).not.toHaveBeenCalled();

    // Fechado, o Escape segue o caminho normal.
    await key('Escape');
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it('digitar uma letra leva à marca que começa com ela', async () => {
    const { combobox, active, key, update } = await render();

    combobox.click();
    await update();
    await key('g');
    expect(active()?.textContent).toContain('GPT');
    await key('c');
    expect(active()?.textContent).toContain('Claude');
  });

  it('Tab confirma a opção destacada, fecha e deixa o foco seguir a ordem natural', async () => {
    const { host, combobox, listbox, key, update } = await render();

    combobox.click();
    await update();
    await key('ArrowDown');
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    combobox.dispatchEvent(tab);
    await update();

    expect(host.model.value).toBe('m0');
    expect(listbox()).toBeNull();
    // O Tab não é cancelado: o navegador leva o foco ao próximo campo.
    expect(tab.defaultPrevented).toBe(false);
  });

  it('clique fora fecha a lista sem trocar o modelo', async () => {
    const { host, root, combobox, listbox, update } = await render();

    combobox.click();
    await update();
    query(root, '#outside').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await update();
    expect(listbox()).toBeNull();
    expect(host.model.value).toBe('m1');
  });

  it('avisa quando a lista abre, por clique ou teclado', async () => {
    const { fixture, combobox, key, update } = await render();
    const opened = vi.fn();
    const picker = fixture.debugElement.children[0]?.componentInstance as ModelPicker;
    picker.opened.subscribe(opened);

    combobox.click();
    await update();
    expect(opened).toHaveBeenCalledTimes(1);
    await key('Escape');
    await key('ArrowDown');
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('desabilitado pelo FormControl, fecha a lista e não abre mais', async () => {
    const { host, combobox, listbox, key, update } = await render();
    combobox.click();
    await update();

    host.model.disable();
    await update();
    expect(combobox.hasAttribute('disabled')).toBe(true);
    expect(listbox()).toBeNull();

    await key('ArrowDown');
    expect(listbox()).toBeNull();
  });

  it('sem valor, pede para escolher o modelo e não marca nenhuma opção', async () => {
    const { combobox, options, picker, update } = await render();

    picker().writeValue(null);
    await update();
    expect(combobox.textContent).toContain('Escolha o modelo');

    combobox.click();
    await update();
    expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual([
      'false',
      'false',
      'false',
    ]);
  });

  it('sem modelos no catálogo, não abre a lista', async () => {
    const { host, combobox, listbox, key, update } = await render();
    host.models.set([]);
    await update();

    expect(combobox.textContent).toContain('Escolha o modelo');
    combobox.click();
    await update();
    expect(listbox()).toBeNull();
    await key('End');
    expect(listbox()).toBeNull();
  });

  it('fechado, Home, End, ArrowUp, Enter e letra abrem a lista no lugar certo', async () => {
    const { host, combobox, listbox, active, key, update } = await render();
    host.model.setValue('m0');
    await update();
    const reopen = async (k: string) => {
      await key('Escape');
      expect(listbox()).toBeNull();
      await key(k);
      expect(listbox()).not.toBeNull();
      return active()?.textContent;
    };

    expect(await reopen('Home')).toContain('Claude');
    expect(await reopen('End')).toContain('Gemini');
    expect(await reopen('ArrowUp')).toContain('GPT');
    expect(await reopen('Enter')).toContain('GPT');
    expect(await reopen('c')).toContain('Claude');
    expect(combobox.getAttribute('aria-expanded')).toBe('true');
  });

  it('atalhos com Ctrl, Meta ou Alt não fazem typeahead', async () => {
    const { combobox, listbox, active, key, update } = await render();

    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      const event = await key('g', { [mod]: true });
      expect(listbox(), mod).toBeNull();
      expect(event.defaultPrevented, mod).toBe(false);
    }

    combobox.click();
    await update();
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      await key('g', { [mod]: true });
      expect(active()?.textContent, mod).toContain('Claude');
    }
  });

  it('a mesma letra alterna entre as marcas que começam com ela', async () => {
    const { combobox, active, key, update } = await render();
    combobox.click();
    await update();

    await key('g');
    expect(active()?.textContent).toContain('GPT');
    await key('g');
    expect(active()?.textContent).toContain('Gemini');
    await key('g');
    expect(active()?.textContent).toContain('GPT');
  });

  it('Espaço com a lista aberta escolhe a opção ativa', async () => {
    const { host, combobox, listbox, key, update } = await render();
    combobox.click();
    await update();

    await key('ArrowDown');
    await key(' ');
    expect(host.model.value).toBe('m0');
    expect(listbox()).toBeNull();
  });

  it('ArrowUp na primeira opção fica nela', async () => {
    const { combobox, active, key, update } = await render();
    combobox.click();
    await update();

    await key('ArrowUp');
    expect(active()?.textContent).toContain('Claude');
  });

  it('marca o campo como tocado ao fechar a lista', async () => {
    const { host, combobox, key, update } = await render();
    combobox.click();
    await update();
    expect(host.model.touched).toBe(false);

    await key('Escape');
    expect(host.model.touched).toBe(true);
  });

  it('escolher o modelo já escolhido não dispara mudança', async () => {
    const { host, combobox, listbox, key, update } = await render();
    const changes = vi.fn();
    host.model.valueChanges.subscribe(changes);
    combobox.click();
    await update();

    await key('Enter');
    expect(listbox()).toBeNull();
    expect(changes).not.toHaveBeenCalled();
    expect(host.model.dirty).toBe(false);
  });

  it('alvos de toque de pelo menos 44 px e foco visível no combobox', async () => {
    const { combobox, options, update } = await render();
    combobox.click();
    await update();

    // O jsdom não mede layout: o teste fixa as classes, e as capturas em
    // 360 px conferem o resultado.
    expect(combobox.classList).toContain('min-h-11');
    for (const o of options()) expect(o.classList).toContain('min-h-11');
    expect(combobox.className).toContain('focus-visible:outline');
  });
});
