import type { ReportWarningCode } from '@ai-chat/shared';
import {
  BUCKET_LABELS,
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
} from './monthly-report-format';

describe('parseExchangeRate (#136)', () => {
  it('converte o câmbio com vírgula para a escala inteira', () => {
    expect(parseExchangeRate('5,40')).toEqual({ ok: true, value: 54_000 });
    expect(parseExchangeRate('5,4321')).toEqual({ ok: true, value: 54_321 });
    expect(parseExchangeRate(' 6 ')).toEqual({ ok: true, value: 60_000 });
  });

  it('aceita ponto como vírgula', () => {
    expect(parseExchangeRate('5.4')).toEqual({ ok: true, value: 54_000 });
  });

  it('campo vazio é "sem dado", nunca zero', () => {
    expect(parseExchangeRate('')).toEqual({ ok: true, value: null });
    expect(parseExchangeRate('   ')).toEqual({ ok: true, value: null });
  });

  it('recusa o que o schema do shared recusa', () => {
    // Abaixo de R$ 1,00: o mínimo do schema pega o valor digitado sem a escala.
    expect(parseExchangeRate('0,99')).toMatchObject({ ok: false });
    expect(parseExchangeRate('0')).toMatchObject({ ok: false });
    expect(parseExchangeRate('100,0001')).toMatchObject({ ok: false });
    expect(parseExchangeRate('1')).toEqual({ ok: true, value: 10_000 });
    expect(parseExchangeRate('100')).toEqual({ ok: true, value: 1_000_000 });
  });

  it('recusa formato fora da máscara, com mensagem clara', () => {
    for (const text of ['5,40001', 'abc', '5,4,0', '-5', '1.000,00']) {
      const result = parseExchangeRate(text);
      expect(result.ok, text).toBe(false);
    }
    expect(parseExchangeRate('5,40001')).toEqual({
      ok: false,
      error: 'Use números com vírgula e até 4 casas decimais, como 5,40.',
    });
    expect(parseExchangeRate('0,5')).toEqual({
      ok: false,
      error: 'Informe um câmbio entre R$ 1,00 e R$ 100,00.',
    });
  });
});

describe('parsePercent (#136)', () => {
  it('converte o percentual em pontos-base', () => {
    expect(parsePercent('5,5')).toEqual({ ok: true, value: 550 });
    expect(parsePercent('12,34')).toEqual({ ok: true, value: 1234 });
    expect(parsePercent('100')).toEqual({ ok: true, value: 10_000 });
  });

  it('zero digitado vale zero; vazio é "sem dado"', () => {
    expect(parsePercent('0')).toEqual({ ok: true, value: 0 });
    expect(parsePercent('0,00')).toEqual({ ok: true, value: 0 });
    expect(parsePercent('')).toEqual({ ok: true, value: null });
  });

  it('recusa acima de 100% e mais de 2 casas', () => {
    expect(parsePercent('100,01')).toEqual({
      ok: false,
      error: 'Informe um percentual entre 0 e 100.',
    });
    expect(parsePercent('5,555')).toEqual({
      ok: false,
      error: 'Use números com vírgula e até 2 casas decimais, como 5,5.',
    });
    expect(parsePercent('-1')).toMatchObject({ ok: false });
  });
});

describe('maskDecimal (#136)', () => {
  it('deixa só dígitos e uma vírgula, com o ponto virando vírgula', () => {
    expect(maskDecimal('5.40', 4)).toBe('5,40');
    expect(maskDecimal('R$ 5,4a', 4)).toBe('5,4');
    expect(maskDecimal('5,4,3', 4)).toBe('5,43');
  });

  it('corta as casas além do limite', () => {
    expect(maskDecimal('5,55555', 2)).toBe('5,55');
    expect(maskDecimal('5,123456', 4)).toBe('5,1234');
  });
});

describe('valores lançados no campo (#136)', () => {
  it('mostra o câmbio com ao menos 2 casas', () => {
    expect(formatExchangeRate(54_000)).toBe('5,40');
    expect(formatExchangeRate(54_321)).toBe('5,4321');
    expect(formatExchangeRate(null)).toBe('');
  });

  it('mostra o percentual sem zeros à direita, e zero como 0', () => {
    expect(formatPercent(550)).toBe('5,5');
    expect(formatPercent(1234)).toBe('12,34');
    expect(formatPercent(0)).toBe('0');
    expect(formatPercent(null)).toBe('');
  });
});

describe('valores do relatório (#136)', () => {
  it('formata reais, dólares e margem em pt-BR', () => {
    expect(formatBrlCents(123_456)).toBe('R$ 1.234,56');
    expect(formatBrlCents(-500)).toBe('-R$ 5,00');
    expect(formatBrlCents(0)).toBe('R$ 0,00');
    expect(formatUsdNano(1_234_500_000)).toBe('US$ 1,2345');
    expect(formatUsdNano(2_000_000_000)).toBe('US$ 2,00');
    expect(formatMarginBps(1234)).toBe('12,34%');
    expect(formatMarginBps(-500)).toBe('-5%');
  });

  it('nomeia as linhas sem termo interno', () => {
    expect(BUCKET_LABELS).toEqual({
      free: 'Free',
      plus: 'Plus',
      pro: 'Pro',
      no_plan: 'Sem plano',
      top_ups: 'Recargas',
    });
  });
});

describe('mês de São Paulo (#136)', () => {
  it('usa o fuso de São Paulo na virada do mês', () => {
    // 02:00 UTC de 1º de janeiro ainda é 31 de dezembro em São Paulo.
    expect(saoPauloMonth(new Date('2027-01-01T02:00:00Z'))).toBe('2026-12');
    expect(saoPauloMonth(new Date('2027-01-01T03:00:00Z'))).toBe('2027-01');
  });

  it('lista os meses do atual para trás', () => {
    expect(recentMonths('2027-02', 4)).toEqual(['2027-02', '2027-01', '2026-12', '2026-11']);
  });

  it('dá nome ao mês', () => {
    expect(monthLabel('2026-12')).toBe('dezembro de 2026');
    expect(monthLabel('2027-01')).toBe('janeiro de 2027');
  });
});

describe('warningText (#136)', () => {
  it('traduz cada aviso com a contagem, no singular e no plural', () => {
    expect(warningText({ code: 'usage_cost_pending', count: 1 })).toBe(
      '1 consumo do mês aguarda o acerto. Só informativo: fica fora do custo e da margem até o acerto.',
    );
    expect(warningText({ code: 'usage_cost_pending', count: 3 })).toBe(
      '3 consumos do mês aguardam o acerto. Só informativo: ficam fora do custo e da margem até o acerto.',
    );
    expect(warningText({ code: 'invalid_document', count: 2 })).toBe(
      '2 registros malformados: o valor da linha deles fica sem dado. O detalhe está no log da API.',
    );
    expect(warningText({ code: 'month_in_progress', count: null })).toBe(
      'O mês ainda não terminou: os valores mudam até o fim dele.',
    );
  });

  it('tem texto para todo código do contrato, sem termo interno', () => {
    const codes: ReportWarningCode[] = [
      'month_in_progress',
      'cost_not_recorded',
      'cost_partially_recorded',
      'classifier_cost_estimated',
      'usage_cost_pending',
      'usage_without_cost',
      'refund_without_cost',
      'free_image_without_cost',
      'paid_image_without_cost',
      'payment_without_amount',
      'invalid_document',
    ];
    for (const code of codes) {
      const text = warningText({ code, count: 2 });
      expect(text, code).not.toMatch(/_|NanoUsd|ledger|uid/);
      expect(text.length, code).toBeGreaterThan(20);
    }
  });
});
