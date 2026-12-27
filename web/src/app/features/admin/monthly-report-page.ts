import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  InjectionToken,
  computed,
  inject,
  signal,
  viewChildren,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  EMPTY_MONTHLY_PARAMETERS,
  type MonthlyParameters,
  type MonthlyReport,
  type ReportAmounts,
  type ReportWarningCode,
} from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { apiErrorMessage } from '../../core/api/api-error-message';
import { ReportsApi } from '../../core/reports/reports-api';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';
import {
  BUCKET_LABELS,
  INFO_WARNINGS,
  formatBrlCents,
  formatExchangeRate,
  formatMarginBps,
  formatPercent,
  formatUsdNano,
  maskDecimal,
  monthLabel,
  parseExchangeRate,
  parsePercent,
  recentMonths,
  saoPauloMonth,
  warningText,
  type ParsedField,
} from './monthly-report-format';

/** Relógio da tela, trocado nos testes. */
export const REPORT_CLOCK = new InjectionToken<() => Date>('REPORT_CLOCK', {
  providedIn: 'root',
  factory: () => () => new Date(),
});

/** Quantos meses o seletor oferece, do atual para trás. */
const MONTHS_IN_SELECTOR = 24;

/** Estado do carregamento do relatório. */
type ReportState =
  | { kind: 'loading' }
  | { kind: 'ready'; report: MonthlyReport }
  | { kind: 'error'; reason: 'unauthenticated' | 'forbidden' | 'other'; message: string };

/** Campo do formulário de câmbio e taxas. */
interface ParameterField {
  key: keyof MonthlyParameters;
  id: string;
  label: string;
  hint: string;
  prefix?: string;
  suffix?: string;
  decimals: number;
  parse: (text: string) => ParsedField;
  format: (value: number | null) => string;
}

const FIELDS: readonly ParameterField[] = [
  {
    key: 'brlPerUsdE4',
    id: 'param-brlPerUsd',
    label: 'Câmbio (R$ por US$)',
    hint: 'Reais por dólar, até 4 casas. Ex.: 5,40.',
    prefix: 'R$',
    decimals: 4,
    parse: parseExchangeRate,
    format: formatExchangeRate,
  },
  {
    key: 'openrouterFeeBps',
    id: 'param-openrouterFee',
    label: 'Taxa da OpenRouter',
    hint: 'Sobre o custo, na compra de créditos. Ex.: 5,5.',
    suffix: '%',
    decimals: 2,
    parse: parsePercent,
    format: formatPercent,
  },
  {
    key: 'paymentFeeBps',
    id: 'param-paymentFee',
    label: 'Taxa efetiva da Stripe',
    hint: 'Sobre a receita, já com o valor fixo por cobrança.',
    suffix: '%',
    decimals: 2,
    parse: parsePercent,
    format: formatPercent,
  },
  {
    key: 'taxBps',
    id: 'param-tax',
    label: 'Impostos',
    hint: 'Sobre a receita.',
    suffix: '%',
    decimals: 2,
    parse: parsePercent,
    format: formatPercent,
  },
];

type FieldTexts = Record<keyof MonthlyParameters, string>;
type FieldErrors = Partial<Record<keyof MonthlyParameters, string>>;

const EMPTY_TEXTS: FieldTexts = {
  brlPerUsdE4: '',
  openrouterFeeBps: '',
  paymentFeeBps: '',
  taxBps: '',
};

/** Linha do relatório já pronta para a tela. */
export interface ReportLine {
  label: string;
  hint: string | null;
  amounts: ReportAmounts;
}

const BUCKET_HINTS: Partial<Record<string, string>> = {
  no_plan: 'Consumo antigo sem plano gravado',
  top_ups: 'Recargas avulsas, sem plano',
};

/** Avisos que dizem que o mês está incompleto, na ordem de prioridade. */
const STATUS_BY_WARNING: readonly [ReportWarningCode, string][] = [
  ['month_in_progress', 'Mês em andamento'],
  ['cost_partially_recorded', 'Mês parcial'],
  ['cost_not_recorded', 'Mês sem registro de custo'],
];

/**
 * Relatório mensal de custo, receita e margem por plano (#136), só para o
 * papel `admin`. "Sem dado" (`null`) nunca vira zero na tela.
 */
@Component({
  imports: [ConfirmDialog, NgTemplateOutlet, RouterLink],
  templateUrl: './monthly-report-page.html',
  host: { class: 'block min-h-dvh bg-canvas' },
})
export class MonthlyReportPage {
  private readonly api = inject(ReportsApi);
  private readonly currentMonth = saoPauloMonth(inject(REPORT_CLOCK)());

  protected readonly months = recentMonths(this.currentMonth, MONTHS_IN_SELECTOR).map((value) => ({
    value,
    label: monthLabel(value),
  }));
  protected readonly fields = FIELDS;
  protected readonly month = signal(this.currentMonth);
  protected readonly monthName = computed(() => monthLabel(this.month()));
  protected readonly state = signal<ReportState>({ kind: 'loading' });
  protected readonly texts = signal<FieldTexts>(EMPTY_TEXTS);
  protected readonly errors = signal<FieldErrors>({});
  /**
   * Meses com gravação em voo, recarga incluída. Cada mês fica bloqueado até a
   * própria operação terminar; o "Salvando" vale só para o mês exibido.
   */
  private readonly savingMonths = signal<ReadonlySet<string>>(new Set());
  protected readonly saving = computed(() => this.savingMonths().has(this.month()));
  protected readonly saveError = signal<string | null>(null);
  protected readonly saveStatus = signal<string | null>(null);
  protected readonly confirming = signal(false);
  private pending: MonthlyParameters | null = null;
  /** Campos que mudam na confirmação: "rótulo: atual → novo". */
  protected readonly changes = signal<string[]>([]);
  /** Sobe a cada pedido: resposta de um mês que já não está escolhido é descartada. */
  private request = 0;
  private readonly inputs = viewChildren<ElementRef<HTMLInputElement>>('paramInput');

  protected readonly report = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.report : null;
  });

  protected readonly lines = computed<ReportLine[]>(() =>
    (this.report()?.rows ?? []).map((row) => ({
      label: BUCKET_LABELS[row.bucket],
      hint: BUCKET_HINTS[row.bucket] ?? null,
      amounts: row,
    })),
  );

  protected readonly warnings = computed(() =>
    (this.report()?.warnings ?? [])
      .map((warning) => ({ text: warningText(warning), info: INFO_WARNINGS.has(warning.code) }))
      // O que mexe no número vem antes do que só informa (Ateliê).
      .sort((a, b) => Number(a.info) - Number(b.info)),
  );

  /** Rótulo do mês incompleto, ou `null` no mês fechado com registro. */
  protected readonly monthStatus = computed(() => {
    const codes = new Set(this.report()?.warnings.map((w) => w.code));
    return STATUS_BY_WARNING.find(([code]) => codes.has(code))?.[1] ?? null;
  });

  protected readonly parametersMissing = computed(() => {
    const parameters = this.report()?.parameters;
    return parameters ? Object.values(parameters).some((value) => value === null) : false;
  });

  protected readonly empty = computed(
    () =>
      this.report()?.rows.every((row) => row.revenueBrlCents === 0 && row.totalCostNanoUsd === 0) ??
      false,
  );

  /** O mês já tem algum campo lançado: gravar sobrescreve. */
  private readonly hasSavedParameters = computed(() => {
    const parameters = this.report()?.parameters;
    return parameters ? Object.values(parameters).some((value) => value !== null) : false;
  });

  constructor() {
    void this.load();
  }

  protected readonly brl = formatBrlCents;
  protected readonly usd = formatUsdNano;
  protected readonly percent = formatMarginBps;

  /** Taxa da Stripe mais impostos; sem dado se faltar um dos dois. */
  protected fees(amounts: ReportAmounts): number | null {
    const { paymentFeeBrlCents: fee, taxBrlCents: tax } = amounts;
    return fee === null || tax === null ? null : fee + tax;
  }

  protected selectMonth(event: Event): void {
    this.month.set((event.target as HTMLSelectElement).value);
    this.saveStatus.set(null);
    this.saveError.set(null);
    void this.load();
  }

  protected retry(): void {
    void this.load();
  }

  protected onInput(field: ParameterField, event: Event): void {
    const element = event.target as HTMLInputElement;
    const masked = maskDecimal(element.value, field.decimals);
    // Reescrever o mesmo texto não muda nada e pode mover o cursor.
    if (element.value !== masked) element.value = masked;
    this.texts.update((texts) => ({ ...texts, [field.key]: masked }));
    this.saveStatus.set(null);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.saving()) return;
    this.saveError.set(null);
    this.saveStatus.set(null);
    const errors: FieldErrors = {};
    const parameters: MonthlyParameters = { ...EMPTY_MONTHLY_PARAMETERS };
    for (const field of FIELDS) {
      const parsed = field.parse(this.texts()[field.key]);
      if (parsed.ok) parameters[field.key] = parsed.value;
      else errors[field.key] = parsed.error;
    }
    this.errors.set(errors);
    const firstInvalid = FIELDS.findIndex((field) => errors[field.key]);
    if (firstInvalid >= 0) {
      this.inputs()[firstInvalid]?.nativeElement.focus();
      return;
    }
    if (this.hasSavedParameters()) {
      this.pending = parameters;
      this.changes.set(changesOf(this.report()?.parameters, parameters));
      this.confirming.set(true);
      return;
    }
    void this.save(parameters);
  }

  protected confirmOverwrite(): void {
    const parameters = this.pending;
    this.confirming.set(false);
    this.pending = null;
    if (parameters) void this.save(parameters);
  }

  protected cancelOverwrite(): void {
    this.confirming.set(false);
    this.pending = null;
  }

  protected describedBy(field: ParameterField): string {
    const ids = [`${field.id}-hint`];
    if (this.errors()[field.key]) ids.push(`${field.id}-error`);
    return ids.join(' ');
  }

  private async save(parameters: MonthlyParameters): Promise<void> {
    const month = this.month();
    // Texto enviado: o que o admin mudar depois disso não é sobrescrito pela recarga.
    const sent = this.texts();
    this.savingMonths.update((months) => new Set(months).add(month));
    try {
      await this.api.saveParameters(month, parameters);
      if (month !== this.month()) return;
      this.saveStatus.set(`Câmbio e taxas de ${monthLabel(month)} salvos.`);
      // Segue "Salvando" até o relatório recalculado chegar.
      await this.load({ keepForm: true, sent });
    } catch (error) {
      if (month === this.month()) this.saveError.set(apiErrorMessage(error));
    } finally {
      this.savingMonths.update((months) => {
        const next = new Set(months);
        next.delete(month);
        return next;
      });
    }
  }

  private async load({
    keepForm = false,
    sent,
  }: { keepForm?: boolean; sent?: FieldTexts } = {}): Promise<void> {
    const request = ++this.request;
    const month = this.month();
    if (!keepForm) {
      this.state.set({ kind: 'loading' });
      this.errors.set({});
    }
    try {
      const report = await this.api.report(month);
      if (request !== this.request) return;
      this.state.set({ kind: 'ready', report });
      const saved = textsOf(report.parameters);
      // Campo editado desde o envio fica como o admin deixou.
      this.texts.update((current) => (sent ? mergeTexts(saved, current, sent) : saved));
    } catch (error) {
      if (request !== this.request) return;
      this.state.set(errorState(error));
    }
  }
}

/** Valor de um campo para a confirmação, com a unidade; vazio é "sem dado". */
function shown(field: ParameterField, value: number | null): string {
  if (value === null) return 'sem dado';
  return `${field.format(value)}${field.suffix ?? ''}`;
}

function changesOf(saved: MonthlyParameters | undefined, next: MonthlyParameters): string[] {
  if (!saved) return [];
  return FIELDS.filter((field) => saved[field.key] !== next[field.key]).map(
    (field) =>
      `${field.label}: ${shown(field, saved[field.key])} → ${shown(field, next[field.key])}`,
  );
}

function mergeTexts(saved: FieldTexts, current: FieldTexts, sent: FieldTexts): FieldTexts {
  const texts = { ...saved };
  for (const field of FIELDS) {
    if (current[field.key] !== sent[field.key]) texts[field.key] = current[field.key];
  }
  return texts;
}

function textsOf(parameters: MonthlyParameters): FieldTexts {
  const texts = { ...EMPTY_TEXTS };
  for (const field of FIELDS) texts[field.key] = field.format(parameters[field.key]);
  return texts;
}

function errorState(error: unknown): ReportState {
  if (error instanceof ApiRequestError && error.status === 401) {
    return {
      kind: 'error',
      reason: 'unauthenticated',
      message: 'Sua sessão expirou. Entre de novo para ver o relatório.',
    };
  }
  if (error instanceof ApiRequestError && error.status === 403) {
    return {
      kind: 'error',
      reason: 'forbidden',
      message:
        'Este relatório é só para administradores do javi-chat. Se você é administrador, saia e entre de novo para atualizar a permissão.',
    };
  }
  return {
    kind: 'error',
    reason: 'other',
    message: 'Não foi possível carregar o relatório. Confira a conexão e tente de novo.',
  };
}
