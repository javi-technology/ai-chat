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

const model = (
  id: string,
  brand: CatalogModel['brand'],
  indicativeMicropoints: number,
): CatalogModel => ({
  id,
  brand,
  indicativeMicropoints,
  contextTokens: 8000,
  acceptsImages: true,
});

/** Catálogo do Pro (#102): Pro, Plus e Free em cada marca, do mais caro ao mais barato. */
const PRO_MODELS: CatalogModel[] = [
  model('claude-opus-5-5', 'claude', 40_000_000),
  model('claude-haiku-5-5', 'claude', 1_000_000),
  model('gpt-6-3-astra', 'gpt', 80_000_000),
  model('gpt-4-1-mini', 'gpt', 3_430_000),
  model('gpt-4-1-nano', 'gpt', 860_000),
  model('gemini-4-neon', 'gemini', 30_000_000),
  model('gemini-3-1-flash-lite', 'gemini', 2_860_000),
  model('gemini-2-5-flash-lite', 'gemini', 860_000),
];

/** Texto lido pelo leitor de tela, sem espaços repetidos. */
const textOf = (el: Element) => el.textContent.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();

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
    // O nome acessível é "Modelo" seguido da marca e do custo do escolhido (#102).
    const [labelId, valueId, ...rest] = required(combobox.getAttribute('aria-labelledby')).split(
      ' ',
    );
    expect(rest).toEqual([]);
    expect(root.querySelector(`#${required(labelId)}`)?.textContent.trim()).toBe('Modelo');
    const value = required(root.querySelector(`#${required(valueId)}`));
    expect(textOf(value)).toBe('Claude, ~0,35 pontos por mensagem');
    // O custo já está à vista ao lado do seletor: no botão, só o leitor de tela o ouve.
    expect(textOf(query(value as HTMLElement, '.sr-only'))).toBe(', ~0,35 pontos por mensagem');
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

  it('abre a lista agrupada por marca, com o escolhido marcado e o custo indicativo (#102)', async () => {
    const { root, combobox, listbox, options, option, update } = await render();

    combobox.click();
    await update();

    const list = required(listbox());
    expect(combobox.getAttribute('aria-expanded')).toBe('true');
    expect(combobox.getAttribute('aria-controls')).toBe(list.id);
    expect(list.querySelectorAll('[role="group"]')).toHaveLength(3);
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

  it('o cabeçalho de cada marca e o botão mostram o ícone, decorativo, com o nome como rótulo (#102)', async () => {
    const { combobox, listbox, options, update } = await render();
    const icon = (el: Element) => required(el.querySelector('svg[data-brand]'));

    expect(icon(combobox).getAttribute('data-brand')).toBe('claude');
    combobox.click();
    await update();

    const groups = Array.from(required(listbox()).querySelectorAll('[role="group"]'));
    expect(groups.map((g) => icon(g).getAttribute('data-brand'))).toEqual([
      'claude',
      'gpt',
      'gemini',
    ]);
    // Um ícone por marca, no cabeçalho; a opção não repete.
    for (const o of options()) expect(o.querySelector('svg[data-brand]')).toBeNull();
    for (const el of [combobox, ...groups]) {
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

  describe('várias opções na mesma marca (#102)', () => {
    async function renderPro() {
      const ctx = await render();
      ctx.host.models.set(PRO_MODELS);
      ctx.host.model.setValue('gpt-4-1-mini');
      await ctx.update();
      ctx.combobox.click();
      await ctx.update();
      const groups = () =>
        Array.from(ctx.root.querySelectorAll<HTMLElement>('[role="listbox"] > [role="group"]'));
      const nameOf = (group: HTMLElement) =>
        textOf(query(ctx.root, `#${required(group.getAttribute('aria-labelledby'))}`));
      return { ...ctx, groups, nameOf };
    }

    it('agrupa por marca, com o nome da marca no grupo e as opções na ordem do catálogo', async () => {
      const { groups, nameOf } = await renderPro();

      expect(
        groups().map((g) => [
          nameOf(g),
          Array.from(g.querySelectorAll('[role="option"]')).map((o) => textOf(o)),
        ]),
      ).toEqual([
        [
          'Claude',
          ['Claude, ~40 pontos por mensagem', 'Claude, ~1 pontos por mensagem, Mais econômica'],
        ],
        [
          'GPT',
          [
            'GPT, ~80 pontos por mensagem',
            'GPT, ~3,43 pontos por mensagem',
            'GPT, ~0,86 pontos por mensagem, Mais econômica',
          ],
        ],
        [
          'Gemini',
          [
            'Gemini, ~30 pontos por mensagem',
            'Gemini, ~2,86 pontos por mensagem',
            'Gemini, ~0,86 pontos por mensagem, Mais econômica',
          ],
        ],
      ]);
    });

    it('o cabeçalho não é opção: visível, sem papel próprio e fora da navegação', async () => {
      const { root, groups } = await renderPro();

      for (const group of groups()) {
        const header = query(root, `#${required(group.getAttribute('aria-labelledby'))}`);
        expect(header.getAttribute('role')).toBe('presentation');
        expect(header.hasAttribute('tabindex')).toBe(false);
        expect(header.classList).not.toContain('sr-only');
      }
    });

    it('não mostra nome técnico, id, plano nem a palavra Free', async () => {
      const { root } = await renderPro();

      expect(root.textContent).not.toMatch(
        /free|plus|\bpro\b|opus|haiku|astra|\bmini\b|nano|neon|flash|lite/i,
      );
    });

    it('marca só a opção escolhida, e o botão diz o custo dela', async () => {
      const { combobox, options } = await renderPro();

      expect(options().filter((o) => o.getAttribute('aria-selected') === 'true')).toHaveLength(1);
      expect(options()[3]?.getAttribute('aria-selected')).toBe('true');
      expect(textOf(combobox)).toBe('GPT, ~3,43 pontos por mensagem');
    });

    it('as setas passam de uma marca à outra e o Enter escolhe a opção da marca', async () => {
      const { host, active, key } = await renderPro();

      await key('Home');
      await key('ArrowDown');
      expect(textOf(required(active()))).toContain('Claude, ~1 ');
      await key('ArrowDown');
      expect(textOf(required(active()))).toContain('GPT, ~80 ');
      await key('End');
      expect(textOf(required(active()))).toContain('Gemini, ~0,86 ');
      await key('Enter');
      expect(host.model.value).toBe('gemini-2-5-flash-lite');
    });

    it('escolhe com clique uma opção mais barata da mesma marca', async () => {
      const { host, options, update } = await renderPro();

      required(options()[4]).click();
      await update();

      expect(host.model.value).toBe('gpt-4-1-nano');
    });

    it('custos que só coincidem no arredondamento saem diferentes na opção e no botão', async () => {
      const { host, options, combobox, update } = await renderPro();
      host.models.set([model('a', 'claude', 10_000_000), model('b', 'claude', 9_996_000)]);
      host.model.setValue('b');
      await update();

      expect(options().map((o) => textOf(o))).toEqual([
        'Claude, ~10 pontos por mensagem',
        'Claude, ~9,996 pontos por mensagem, Mais econômica',
      ]);
      expect(textOf(combobox)).toBe('Claude, ~9,996 pontos por mensagem');
    });

    it('com o mesmo custo exato, a do plano mais alto é a mais avançada, na opção e no botão', async () => {
      const { host, options, combobox, update } = await renderPro();
      host.models.set([model('a', 'claude', 10_000_000), model('b', 'claude', 10_000_000)]);
      host.model.setValue('a');
      await update();

      expect(options().map((o) => textOf(o))).toEqual([
        'Claude, ~10 pontos por mensagem, Mais avançada',
        'Claude, ~10 pontos por mensagem',
      ]);
      expect(textOf(combobox)).toBe('Claude, ~10 pontos por mensagem, Mais avançada');
      host.model.setValue('b');
      await update();
      expect(textOf(combobox)).toBe('Claude, ~10 pontos por mensagem');
    });

    it('com três opções de custo exato igual, a do meio é a intermediária, na opção e no botão', async () => {
      const { host, options, combobox, update } = await renderPro();
      host.models.set(['a', 'b', 'c'].map((id) => model(id, 'gpt', 10_000_000)));
      host.model.setValue('b');
      await update();

      expect(options().map((o) => textOf(o))).toEqual([
        'GPT, ~10 pontos por mensagem, Mais avançada',
        'GPT, ~10 pontos por mensagem, Intermediária',
        'GPT, ~10 pontos por mensagem',
      ]);
      expect(textOf(combobox)).toBe('GPT, ~10 pontos por mensagem, Intermediária');
    });

    it('os nomes acessíveis são únicos na marca em Pro, Plus e Free, com custos iguais ou quase iguais', async () => {
      const { host, options, update } = await renderPro();
      // Iguais, só iguais no arredondamento e distantes.
      const costs = [10_000_000, 9_999_999, 9_996_000, 860_000];
      // Opções por marca: Free 1, Plus até 2 e Pro até 3.
      const catalogs = costs.flatMap((a) => [
        [a],
        ...costs.flatMap((b) => [[a, b], ...costs.map((c) => [a, b, c])]),
      ]);
      for (const catalog of catalogs) {
        const sorted = [...catalog].sort((a, b) => b - a);
        host.models.set(sorted.map((cost, i) => model(`m${String(i)}`, 'gpt', cost)));
        await update();
        const names = options().map((o) => textOf(o));
        expect(names).toHaveLength(catalog.length);
        expect(new Set(names).size, names.join(' | ')).toBe(names.length);
      }
    });

    it('com o mesmo custo, nenhuma é a mais econômica; opção única também não', async () => {
      const { host, options, update } = await renderPro();
      host.models.set([
        model('a', 'claude', 1_000_000),
        model('b', 'gpt', 2_000_000),
        model('c', 'gpt', 2_000_000),
      ]);
      await update();

      for (const o of options()) expect(o.textContent).not.toContain('econômica');
    });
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
    // Lista de 100 px no topo da tela; a primeira opção leva junto o cabeçalho da marca (#102).
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const list = this.closest<HTMLElement>('[role="listbox"]');
        if (this.getAttribute('role') === 'listbox') return new DOMRect(0, 0, 288, 100);
        if (this.getAttribute('role') === 'option' && list) {
          const index = Array.from(list.querySelectorAll('[role="option"]')).indexOf(this);
          // Cada grupo (uma opção por marca aqui): cabeçalho de 30 px e opção de 60.
          return new DOMRect(0, index * 90 + 30 - list.scrollTop, 288, 60);
        }
        if (this.getAttribute('role') === 'presentation' && list) {
          const index = Array.from(list.querySelectorAll('[role="presentation"]')).indexOf(this);
          return new DOMRect(0, index * 90 - list.scrollTop, 288, 30);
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
      expect(list.scrollTop).toBe(170);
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
