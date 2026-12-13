import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import type { CatalogResponse } from '@ai-chat/shared';
import { query, required } from '../../../../testing/dom';
import { ModelPicker } from './model-picker';

const TIERS: CatalogResponse['tiers'] = [
  {
    tier: 'basic',
    available: true,
    models: [
      { id: 'm1', name: 'Modelo Um', indicativeMicropoints: 350_000, contextTokens: 100 },
      { id: 'm0', name: 'Modelo Barato', indicativeMicropoints: 100_000, contextTokens: 8000 },
    ],
  },
  { tier: 'standard', available: false, models: [] },
  {
    tier: 'premium',
    available: false,
    models: [{ id: 'p1', name: 'Topo', indicativeMicropoints: 20_000_000, contextTokens: 8000 }],
  },
];

@Component({
  imports: [ModelPicker, ReactiveFormsModule],
  template: `
    <app-model-picker [tiers]="tiers" [formControl]="model" />
    <button type="button" id="outside">fora</button>
  `,
})
class Host {
  readonly tiers = TIERS;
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
  const key = async (k: string) => {
    combobox.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
    );
    await fixture.whenStable();
  };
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
    update,
  };
}

describe('ModelPicker', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('é um combobox rotulado "Modelo" que mostra o modelo escolhido, fechado', async () => {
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
    expect(root.querySelector(`#${required(valueId)}`)?.textContent.trim()).toBe('Modelo Um');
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

  it('abre a lista agrupada por faixa, com o escolhido marcado e as faixas fora do plano travadas', async () => {
    const { root, combobox, listbox, options, option, update } = await render();

    combobox.click();
    await update();

    const list = required(listbox());
    expect(combobox.getAttribute('aria-expanded')).toBe('true');
    expect(combobox.getAttribute('aria-controls')).toBe(list.id);
    // Faixas sem modelo não viram grupo vazio.
    const groups = Array.from(list.querySelectorAll<HTMLElement>('[role="group"]')).map((g) =>
      root.querySelector(`#${required(g.getAttribute('aria-labelledby'))}`)?.textContent.trim(),
    );
    expect(groups).toEqual(['Básico', 'Premium']);
    expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    expect(option('Topo').getAttribute('aria-disabled')).toBe('true');
    expect(option('Topo').textContent).toContain('não incluso no seu plano');
    expect(option('Modelo Um').getAttribute('aria-disabled')).toBeNull();
    // Custo indicativo de cada modelo, como na linha do compositor.
    expect(option('Modelo Barato').textContent).toContain('~0,1 ponto');
  });

  it('escolhe com clique, fecha e devolve o foco ao combobox', async () => {
    const { host, combobox, listbox, option, update } = await render();

    combobox.click();
    await update();
    option('Modelo Barato').click();
    await update();

    expect(host.model.value).toBe('m0');
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(combobox);
    expect(combobox.textContent).toContain('Modelo Barato');
  });

  it('o foco fica no combobox: lista e opções não são focáveis nem tratam teclas', async () => {
    const { host, combobox, listbox, options, option, update } = await render();
    combobox.focus();
    combobox.click();
    await update();

    expect(required(listbox()).hasAttribute('tabindex')).toBe(false);
    for (const o of options()) expect(o.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).toBe(combobox);
    expect(combobox.getAttribute('aria-activedescendant')).toBe(option('Modelo Um').id);

    // Só o combobox trata o teclado; a opção não escolhe sozinha.
    option('Modelo Barato').dispatchEvent(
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

    await pointer(option('Modelo Barato'), 'pointerenter', 'touch');
    expect(active()?.textContent).toContain('Modelo Um');
    await pointer(option('Modelo Barato'), 'pointermove', 'mouse');
    expect(active()?.textContent).toContain('Modelo Um');
    await pointer(option('Modelo Barato'), 'pointerenter', 'mouse');
    expect(active()?.textContent).toContain('Modelo Barato');
  });

  it('rola até a opção ativa só quando ela muda pelo teclado', async () => {
    const scroll = vi.fn();
    // O jsdom não implementa `scrollIntoView`.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    try {
      const { combobox, option, key, update } = await render();
      combobox.click();
      await update();
      scroll.mockClear();

      option('Topo').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      await update();
      expect(scroll).not.toHaveBeenCalled();

      await key('Home');
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(option('Modelo Um'));
      // Sem mudar o índice, não rola de novo.
      await key('ArrowUp');
      expect(scroll).toHaveBeenCalledTimes(1);
      await key('ArrowDown');
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(scroll.mock.contexts[1]).toBe(option('Modelo Barato'));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('modelo fora do plano não é escolhido pelo clique', async () => {
    const { host, combobox, listbox, option, update } = await render();

    combobox.click();
    await update();
    option('Topo').click();
    await update();

    expect(host.model.value).toBe('m1');
    expect(listbox()).not.toBeNull();
  });

  it('navega pelo teclado: setas, Home, End, Enter e Escape', async () => {
    const { host, combobox, listbox, active, key } = await render();

    await key('ArrowDown');
    expect(listbox()).not.toBeNull();
    // Abre no escolhido.
    expect(active()?.textContent).toContain('Modelo Um');

    await key('ArrowDown');
    expect(active()?.textContent).toContain('Modelo Barato');
    // Os travados também são alcançados, para o leitor de tela anunciar.
    await key('End');
    expect(active()?.textContent).toContain('Topo');
    await key('ArrowDown');
    expect(active()?.textContent).toContain('Topo');
    // Enter no travado não escolhe nem fecha.
    await key('Enter');
    expect(host.model.value).toBe('m1');
    expect(listbox()).not.toBeNull();

    await key('Home');
    expect(active()?.textContent).toContain('Modelo Um');
    await key('ArrowDown');
    await key('ArrowUp');
    await key('ArrowDown');
    await key('Enter');
    expect(host.model.value).toBe('m0');
    expect(listbox()).toBeNull();
    expect(combobox.hasAttribute('aria-activedescendant')).toBe(false);

    await key(' ');
    expect(active()?.textContent).toContain('Modelo Barato');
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

  it('digitar uma letra leva ao modelo que começa com ela', async () => {
    const { combobox, active, key, update } = await render();

    combobox.click();
    await update();
    await key('t');
    expect(active()?.textContent).toContain('Topo');
    await key('m');
    expect(active()?.textContent).toContain('Modelo Um');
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

  it('Tab num modelo fora do plano fecha sem trocar o modelo', async () => {
    const { host, combobox, listbox, key, update } = await render();

    combobox.click();
    await update();
    await key('End');
    await key('Tab');

    expect(host.model.value).toBe('m1');
    expect(listbox()).toBeNull();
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
