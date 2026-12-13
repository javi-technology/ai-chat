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
import type { CatalogModel, CatalogResponse, Tier } from '@ai-chat/shared';
import { formatPoints } from '../chat-format';

/** Gera IDs únicos entre as instâncias do seletor. */
let nextId = 0;

export const TIER_LABELS: Record<Tier, string> = {
  basic: 'Básico',
  standard: 'Padrão',
  advanced: 'Avançado',
  premium: 'Premium',
};

interface PickerItem {
  model: CatalogModel;
  available: boolean;
  index: number;
}

interface PickerGroup {
  tier: Tier;
  label: string;
  available: boolean;
  items: PickerItem[];
}

/**
 * Seletor de modelo no padrão "select-only combobox" da WAI-ARIA: o foco fica
 * no botão (`role="combobox"`) e a opção ativa vai em `aria-activedescendant`.
 * Agrupa por faixa; modelo fora do plano é anunciado e alcançável pelo
 * teclado, mas não pode ser escolhido. Liga-se a um `FormControl`.
 */
@Component({
  selector: 'app-model-picker',
  templateUrl: './model-picker.html',
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ModelPicker), multi: true },
  ],
  host: {
    class: 'relative block min-w-0',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
  },
})
export class ModelPicker implements ControlValueAccessor {
  readonly tiers = input.required<CatalogResponse['tiers']>();
  /** A lista abriu (a página fecha o painel de conversas no celular). */
  readonly opened = output();

  protected readonly formatPoints = formatPoints;
  protected readonly idPrefix = `model-picker-${String(++nextId)}`;
  protected readonly labelId = `${this.idPrefix}-label`;
  protected readonly valueId = `${this.idPrefix}-value`;
  protected readonly listId = `${this.idPrefix}-list`;

  protected readonly value = signal('');
  protected readonly open = signal(false);
  protected readonly activeIndex = signal(-1);
  protected readonly disabled = signal(false);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');

  private onChange: (value: string) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  protected readonly groups = computed<PickerGroup[]>(() => {
    let index = 0;
    return this.tiers()
      .filter((tier) => tier.models.length > 0)
      .map((tier) => ({
        tier: tier.tier,
        label: TIER_LABELS[tier.tier],
        available: tier.available,
        items: tier.models.map((model) => ({ model, available: tier.available, index: index++ })),
      }));
  });

  private readonly items = computed(() => this.groups().flatMap((g) => g.items));

  protected readonly selected = computed(
    () => this.items().find((item) => item.model.id === this.value()) ?? null,
  );

  protected readonly activeId = computed(() =>
    this.open() && this.activeIndex() >= 0 ? this.optionId(this.activeIndex()) : null,
  );

  constructor() {
    // A opção ativa fica sempre à vista na lista rolável.
    afterRenderEffect(() => {
      const id = this.activeId();
      if (id === null) return;
      const option = this.host.nativeElement.querySelector<HTMLElement>(`#${id}`);
      // O jsdom não implementa `scrollIntoView`.
      if (typeof option?.scrollIntoView === 'function') option.scrollIntoView({ block: 'nearest' });
    });
  }

  protected optionId(index: number): string {
    return `${this.idPrefix}-option-${String(index)}`;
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
    if (!item.available) return;
    this.select(item);
    this.close();
    this.trigger().nativeElement.focus();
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
        this.activeIndex.update((i) => Math.min(i + 1, last));
        break;
      case 'ArrowUp':
        this.activeIndex.update((i) => Math.max(i - 1, 0));
        break;
      case 'Home':
        this.activeIndex.set(0);
        break;
      case 'End':
        this.activeIndex.set(last);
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
        // WAI-ARIA APG: o Tab confirma a opção destacada (se for do plano) e
        // fecha. Sem `preventDefault`, o foco segue a ordem natural.
        const item = this.items()[this.activeIndex()];
        if (item?.available) this.select(item);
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
    this.activeIndex.set(index ?? Math.max(this.selected()?.index ?? 0, 0));
    this.open.set(true);
    this.opened.emit();
  }

  private close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.activeIndex.set(-1);
    this.onTouched();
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

  /** Vai ao próximo modelo (depois do ativo, em ciclo) que começa com a letra. */
  private typeahead(key: string): void {
    const items = this.items();
    const letter = key.toLocaleLowerCase('pt-BR');
    const start = this.activeIndex();
    for (let step = 1; step <= items.length; step++) {
      const item = items[(start + step) % items.length];
      if (item?.model.name.toLocaleLowerCase('pt-BR').startsWith(letter)) {
        this.activeIndex.set(item.index);
        return;
      }
    }
  }
}
