import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  forwardRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR, type ControlValueAccessor } from '@angular/forms';
import {
  BRAND_LABELS,
  BRANDS,
  type Brand,
  type CatalogModel,
  type FreeModelsReason,
} from '@ai-chat/shared';
import { BrandIcon } from '../brand-icon/brand-icon';
import { optionLabels, withPointsUnit } from '../chat-format';
import { PANEL_WIDTH_PX, panelPlacement, revealScrollTop } from './panel-position';

/** Gera IDs únicos entre as instâncias do seletor. */
let nextId = 0;

interface PickerItem {
  model: CatalogModel;
  /** Nome público da marca, no nome acessível da opção (#92). */
  label: string;
  /** Posição na lista inteira, na ordem da tela. */
  index: number;
  /** Custo em pontos que distingue a opção na marca (`optionLabels`). */
  points: string;
  /** O que a distingue das de mesmo custo exato na marca (`optionLabels`). */
  qualifier: string | null;
  /** Única mais barata entre as várias opções da marca (#102). */
  cheapest: boolean;
}

interface PickerGroup {
  brand: Brand;
  label: string;
  items: PickerItem[];
}

/** O modelo custa menos que todos os outros da marca; opção única não conta. */
function isCheapest(model: CatalogModel, siblings: readonly CatalogModel[]): boolean {
  const others = siblings.filter((other) => other.id !== model.id);
  return (
    others.length > 0 &&
    others.every((other) => model.indicativeMicropoints < other.indicativeMicropoints)
  );
}

/**
 * Seletor de modelo no padrão "select-only combobox" da WAI-ARIA: o foco fica
 * no botão (`role="combobox"`) e a opção ativa vai em `aria-activedescendant`.
 * Opções agrupadas por marca (#102), cada uma com o custo indicativo, sem nome
 * técnico nem plano de origem. Liga-se a um `FormControl`, cujo valor é o id do modelo.
 */
@Component({
  selector: 'app-model-picker',
  templateUrl: './model-picker.html',
  imports: [BrandIcon],
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ModelPicker), multi: true },
  ],
  host: {
    class: 'relative block min-w-0',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
  },
})
export class ModelPicker implements ControlValueAccessor {
  protected readonly withPointsUnit = withPointsUnit;
  readonly models = input.required<readonly CatalogModel[]>();
  /** `free_quota` na cota diária do Free (#92); `null` com o saldo do plano. */
  readonly freeModels = input<FreeModelsReason | null>(null);
  /** Aviso do motivo: nome acessível do botão e linha visível na lista. */
  protected readonly freeNote = computed(() =>
    this.freeModels() === 'free_quota'
      ? {
          spoken: 'Usando a cota diária do Free',
          shown: 'Sem pontos do plano: usando a cota diária do Free.',
        }
      : null,
  );
  /** A lista abriu (a página fecha o painel de conversas no celular). */
  readonly opened = output();

  protected readonly idPrefix = `model-picker-${String(++nextId)}`;
  protected readonly labelId = `${this.idPrefix}-label`;
  protected readonly valueId = `${this.idPrefix}-value`;
  protected readonly listId = `${this.idPrefix}-list`;
  protected readonly noteId = `${this.idPrefix}-note`;

  protected readonly value = signal('');
  protected readonly open = signal(false);
  protected readonly activeIndex = signal(-1);
  protected readonly disabled = signal(false);
  /** Deslocamento e largura do painel, relativos ao botão. */
  protected readonly placement = signal({ offset: 0, width: PANEL_WIDTH_PX });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');

  /** A próxima mudança da opção ativa veio do teclado e deve rolar até ela. */
  private scrollPending = false;

  private onChange: (value: string) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  /** Marcas com opções, na ordem de `BRANDS`; dentro delas, a ordem do catálogo. */
  protected readonly groups = computed<PickerGroup[]>(() => {
    let index = 0;
    const labels = optionLabels(this.models());
    return BRANDS.flatMap((brand) => {
      const models = this.models().filter((model) => model.brand === brand);
      if (models.length === 0) return [];
      const label = BRAND_LABELS[brand];
      const items = models.map((model) => ({
        model,
        label,
        index: index++,
        points: labels.get(model.id)?.points ?? '',
        qualifier: labels.get(model.id)?.qualifier ?? null,
        cheapest: isCheapest(model, models),
      }));
      return [{ brand, label, items }];
    });
  });

  protected readonly items = computed<PickerItem[]>(() => this.groups().flatMap((g) => g.items));

  protected readonly selected = computed(
    () => this.items().find((item) => item.model.id === this.value()) ?? null,
  );

  protected readonly activeId = computed(() =>
    this.open() && this.activeIndex() >= 0 ? this.optionId(this.activeIndex()) : null,
  );

  constructor() {
    // Ao abrir e pelo teclado, a opção ativa fica à vista na lista rolável;
    // o mouse não rola a lista sob o ponteiro.
    afterRenderEffect(() => {
      const id = this.activeId();
      if (id === null || !this.scrollPending) return;
      this.scrollPending = false;
      const option = this.host.nativeElement.querySelector<HTMLElement>(`#${id}`);
      const list = option?.closest<HTMLElement>('[role="listbox"]');
      if (!option || !list) return;
      // Só a lista rola (#92, Lupa): o scrollIntoView rolava também o
      // contêiner da página na horizontal.
      const view = list.getBoundingClientRect();
      const item = option.getBoundingClientRect();
      // A primeira opção da marca traz junto o cabeçalho dela (#102).
      const header = option.previousElementSibling;
      const top =
        header?.getAttribute('role') === 'presentation'
          ? header.getBoundingClientRect().top
          : item.top;
      list.scrollTop = revealScrollTop({
        scrollTop: list.scrollTop,
        viewTop: view.top,
        viewHeight: view.height,
        itemTop: top,
        itemHeight: item.bottom - top,
      });
    });
  }

  protected optionId(index: number): string {
    return `${this.idPrefix}-option-${String(index)}`;
  }

  protected groupId(brand: Brand): string {
    return `${this.idPrefix}-group-${brand}`;
  }

  writeValue(value: string | null): void {
    this.value.set(value ?? '');
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.disabled.set(disabled);
    if (disabled) this.close();
  }

  protected toggle(): void {
    if (this.open()) this.close();
    else this.show();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (this.open()) this.onOpenKeydown(event);
    else this.onClosedKeydown(event);
  }

  protected choose(item: PickerItem): void {
    this.select(item);
    this.close();
    this.trigger().nativeElement.focus();
  }

  /** Só o mouse destaca ao passar: no toque, o pointerenter vem antes do clique. */
  protected onPointerEnter(event: PointerEvent, item: PickerItem): void {
    if (event.pointerType !== 'mouse') return;
    this.activate(item.index, false);
  }

  protected onDocumentPointerDown(event: Event): void {
    if (!this.open()) return;
    const target = event.target;
    if (target instanceof Node && this.host.nativeElement.contains(target)) return;
    this.close();
  }

  private onClosedKeydown(event: KeyboardEvent): void {
    const items = this.items();
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        this.show();
        break;
      case 'Home':
        this.show(0);
        break;
      case 'End':
        this.show(items.length - 1);
        break;
      default:
        if (!this.isTypeahead(event)) return;
        this.show();
        this.typeahead(event.key);
    }
    event.preventDefault();
  }

  private onOpenKeydown(event: KeyboardEvent): void {
    const last = this.items().length - 1;
    switch (event.key) {
      case 'ArrowDown':
        this.activate(Math.min(this.activeIndex() + 1, last));
        break;
      case 'ArrowUp':
        this.activate(Math.max(this.activeIndex() - 1, 0));
        break;
      case 'Home':
        this.activate(0);
        break;
      case 'End':
        this.activate(last);
        break;
      case 'Enter':
      case ' ': {
        const item = this.items()[this.activeIndex()];
        if (item) this.choose(item);
        break;
      }
      case 'Escape':
        // O Escape é da lista: não fecha também o painel de conversas.
        event.stopPropagation();
        this.close();
        break;
      case 'Tab': {
        // WAI-ARIA APG: o Tab confirma a opção destacada e fecha. Sem
        // `preventDefault`, o foco segue a ordem natural.
        const item = this.items()[this.activeIndex()];
        if (item) this.select(item);
        this.close();
        return;
      }
      default:
        if (!this.isTypeahead(event)) return;
        this.typeahead(event.key);
    }
    event.preventDefault();
  }

  private select(item: PickerItem): void {
    if (item.model.id === this.value()) return;
    this.value.set(item.model.id);
    this.onChange(item.model.id);
  }

  private show(index?: number): void {
    if (this.disabled() || this.items().length === 0) return;
    this.scrollPending = true;
    this.activeIndex.set(index ?? Math.max(this.selected()?.index ?? 0, 0));
    // Painel inteiro na tela (#92, Lupa), medido ao abrir.
    this.placement.set(
      panelPlacement({
        viewportWidth: window.innerWidth,
        anchorLeft: this.host.nativeElement.getBoundingClientRect().left,
      }),
    );
    this.open.set(true);
    this.opened.emit();
  }

  private close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.scrollPending = false;
    this.activeIndex.set(-1);
    this.onTouched();
  }

  /** Muda a opção ativa; `scroll` só quando a mudança vem do teclado. */
  private activate(index: number, scroll = true): void {
    if (index === this.activeIndex()) return;
    this.scrollPending = scroll;
    this.activeIndex.set(index);
  }

  private isTypeahead(event: KeyboardEvent): boolean {
    return (
      event.key.length === 1 &&
      event.key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    );
  }

  /** Vai à próxima opção (depois da ativa, em ciclo) cuja marca começa com a letra. */
  private typeahead(key: string): void {
    const items = this.items();
    const letter = key.toLocaleLowerCase('pt-BR');
    const start = this.activeIndex();
    for (let step = 1; step <= items.length; step++) {
      const item = items[(start + step) % items.length];
      if (item?.label.toLocaleLowerCase('pt-BR').startsWith(letter)) {
        this.activate(item.index);
        return;
      }
    }
  }
}
