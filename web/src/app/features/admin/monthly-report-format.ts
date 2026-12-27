import {
  monthlyParametersSchema,
  type ReportBucket,
  type ReportWarning,
  type ReportWarningCode,
} from '@ai-chat/shared';

/** Campo lido do formulário: valor na escala inteira (`null` é "sem dado") ou erro. */
export type ParsedField = { ok: true; value: number | null } | { ok: false; error: string };

/** Escala do câmbio (`brlPerUsdE4`) e dos percentuais (pontos-base). */
const EXCHANGE_DECIMALS = 4;
const PERCENT_DECIMALS = 2;

const EXCHANGE_FORMAT_ERROR = 'Use números com vírgula e até 4 casas decimais, como 5,40.';
const EXCHANGE_RANGE_ERROR = 'Informe um câmbio entre R$ 1,00 e R$ 100,00.';
const PERCENT_FORMAT_ERROR = 'Use números com vírgula e até 2 casas decimais, como 5,5.';
const PERCENT_RANGE_ERROR = 'Informe um percentual entre 0 e 100.';

/** Número decimal digitado (vírgula ou ponto) na escala inteira; `undefined` fora do formato. */
function scaled(text: string, decimals: number): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const match = /^(\d{1,7})(?:[,.](\d+))?$/.exec(trimmed);
  if (!match) return undefined;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return undefined;
  return Number(match[1]) * 10 ** decimals + Number(fraction.padEnd(decimals, '0'));
}

/**
 * Lê um campo e confere com o schema do `shared`, o mesmo que a API usa no
 * `PUT`: a tela nunca aceita o que a API recusaria.
 */
function parseField(
  text: string,
  decimals: number,
  field: 'brlPerUsdE4' | 'openrouterFeeBps',
  formatError: string,
  rangeError: string,
): ParsedField {
  const value = scaled(text, decimals);
  if (value === undefined) return { ok: false, error: formatError };
  if (value === null) return { ok: true, value };
  return monthlyParametersSchema.shape[field].safeParse(value).success
    ? { ok: true, value }
    : { ok: false, error: rangeError };
}

/** Câmbio em reais por dólar ("5,40") em `brlPerUsdE4` (54.000). */
export function parseExchangeRate(text: string): ParsedField {
  return parseField(
    text,
    EXCHANGE_DECIMALS,
    'brlPerUsdE4',
    EXCHANGE_FORMAT_ERROR,
    EXCHANGE_RANGE_ERROR,
  );
}

/** Percentual ("5,5") em pontos-base (550). Os três percentuais têm o mesmo schema. */
export function parsePercent(text: string): ParsedField {
  return parseField(
    text,
    PERCENT_DECIMALS,
    'openrouterFeeBps',
    PERCENT_FORMAT_ERROR,
    PERCENT_RANGE_ERROR,
  );
}

/** Máscara do campo decimal: só dígitos e uma vírgula, com até `decimals` casas. */
export function maskDecimal(text: string, decimals: number): string {
  const normalized = text.replace(/\./g, ',').replace(/[^\d,]/g, '');
  const [whole = '', ...rest] = normalized.split(',');
  if (rest.length === 0) return whole;
  return `${whole},${rest.join('').slice(0, decimals)}`;
}

/** Número na escala inteira como texto do campo, sem zeros à direita além de `minDecimals`. */
function unscaled(value: number, decimals: number, minDecimals: number): string {
  const whole = Math.trunc(value / 10 ** decimals);
  let fraction = String(value % 10 ** decimals)
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  if (fraction.length < minDecimals) fraction = fraction.padEnd(minDecimals, '0');
  return fraction === '' ? String(whole) : `${String(whole)},${fraction}`;
}

/** `brlPerUsdE4` no campo; vazio é "sem dado". */
export function formatExchangeRate(value: number | null): string {
  return value === null ? '' : unscaled(value, EXCHANGE_DECIMALS, 2);
}

/** Pontos-base no campo; zero aparece como 0, vazio é "sem dado". */
export function formatPercent(value: number | null): string {
  return value === null ? '' : unscaled(value, PERCENT_DECIMALS, 0);
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const USD = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const PERCENT = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });

/** O `Intl` separa o símbolo com espaço sem quebra; a tela usa o espaço comum. */
const plainSpaces = (text: string) => text.replace(/\s/g, ' ');

export function formatBrlCents(cents: number): string {
  return plainSpaces(BRL.format(cents / 100));
}

export function formatUsdNano(nanoUsd: number): string {
  return `US$ ${USD.format(nanoUsd / 1e9)}`;
}

export function formatMarginBps(bps: number): string {
  return `${PERCENT.format(bps / 100)}%`;
}

/** Nome de cada linha do relatório, como o administrador conhece. */
export const BUCKET_LABELS: Readonly<Record<ReportBucket, string>> = {
  free: 'Free',
  plus: 'Plus',
  pro: 'Pro',
  no_plan: 'Sem plano',
  top_ups: 'Recargas',
};

const SAO_PAULO_MONTH = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
});

/** Mês `AAAA-MM` em America/Sao_Paulo, o mesmo calendário do relatório. */
export function saoPauloMonth(date: Date): string {
  return SAO_PAULO_MONTH.format(date).slice(0, 7);
}

/** `count` meses, do `month` para trás. */
export function recentMonths(month: string, count: number): string[] {
  const [year = 0, monthNumber = 1] = month.split('-').map(Number);
  return Array.from({ length: count }, (_, index) => {
    const total = year * 12 + (monthNumber - 1) - index;
    return `${String(Math.floor(total / 12))}-${String((total % 12) + 1).padStart(2, '0')}`;
  });
}

const MONTH_NAME = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

/** "dezembro de 2026". */
export function monthLabel(month: string): string {
  return MONTH_NAME.format(new Date(`${month}-15T12:00:00Z`));
}

/** Singular e plural de uma frase com a contagem. */
type Phrase = (n: string, plural: boolean) => string;

const WARNING_TEXTS: Readonly<Record<ReportWarningCode, Phrase>> = {
  month_in_progress: () => 'O mês ainda não terminou: os valores mudam até o fim dele.',
  cost_not_recorded: () =>
    'Este mês é anterior ao registro do custo do classificador e das imagens: custo e margem ficam sem dado.',
  cost_partially_recorded: () =>
    'O registro do custo do classificador e das imagens começou neste mês: o custo de antes dele fica sem dado.',
  classifier_cost_estimated: (n, p) =>
    p
      ? `${n} chamadas do classificador sem custo informado, contadas pelo pior caso: a margem é uma estimativa.`
      : `${n} chamada do classificador sem custo informado, contada pelo pior caso: a margem é uma estimativa.`,
  usage_cost_pending: (n, p) =>
    p
      ? `${n} consumos do mês aguardam o acerto. Só informativo: ficam fora do custo e da margem até o acerto.`
      : `${n} consumo do mês aguarda o acerto. Só informativo: fica fora do custo e da margem até o acerto.`,
  usage_without_cost: (n, p) =>
    `${n} ${p ? 'lançamentos' : 'lançamento'} de consumo sem custo: o custo de consumo fica sem dado.`,
  refund_without_cost: (n, p) =>
    `${n} ${p ? 'estornos' : 'estorno'} sem custo: só o valor estornado fica sem dado.`,
  free_image_without_cost: (n, p) =>
    `${n} ${p ? 'imagens grátis' : 'imagem grátis'} sem custo informado: o custo das imagens grátis fica sem dado.`,
  paid_image_without_cost: (n, p) =>
    `${n} ${p ? 'imagens pagas' : 'imagem paga'} sem custo: o custo de consumo fica sem dado.`,
  payment_without_amount: (n, p) =>
    `${n} ${p ? 'pagamentos' : 'pagamento'} sem valor em reais: a receita fica sem dado.`,
  invalid_document: (n, p) =>
    p
      ? `${n} registros malformados: o valor da linha deles fica sem dado. O detalhe está no log da API.`
      : `${n} registro malformado: o valor da linha dele fica sem dado. O detalhe está no log da API.`,
};

/** Aviso do relatório em linguagem clara, com a contagem e sem id nem dado pessoal. */
export function warningText({ code, count }: ReportWarning): string {
  const n = count ?? 0;
  return WARNING_TEXTS[code](new Intl.NumberFormat('pt-BR').format(n), n !== 1);
}

/** Avisos que só informam e não mexem na margem. */
export const INFO_WARNINGS: ReadonlySet<ReportWarningCode> = new Set([
  'month_in_progress',
  'usage_cost_pending',
]);
