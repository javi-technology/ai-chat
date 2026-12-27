import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { MonthlyReport } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { ReportsApi } from '../../core/reports/reports-api';
import { buttonByText, query, required, type } from '../../../testing/dom';
import { settle } from '../../../testing/fake-auth-gateway';
import {
  THEMES,
  VIEWPORTS,
  contrastRatio,
  expectInsideViewport,
  expectNoHorizontalOverflow,
  expectReadableTitle,
  useTheme,
  useViewport,
  type Viewport,
} from '../../../testing/layout';
import { EMPTY_REPORT, FULL_REPORT, PARTIAL_REPORT } from '../../../testing/monthly-report';
import { MonthlyReportPage, REPORT_CLOCK } from './monthly-report-page';

const NOW = new Date('2026-12-10T15:00:00Z');

/** As 4 larguras do projeto e os dois lados dos cortes de 640/1024 px (Ateliê). */
const WIDTHS = [
  ...VIEWPORTS,
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
] as unknown as Viewport[];

async function render(report: () => Promise<MonthlyReport>) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ReportsApi, useValue: { report, saveParameters: () => new Promise(() => {}) } },
      { provide: REPORT_CLOCK, useValue: () => NOW },
    ],
  });
  const fixture = TestBed.createComponent(MonthlyReportPage);
  await settle(fixture);
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

/** Elementos visíveis (o `display: none` da tabela ou dos cartões não conta). */
function visible(root: ParentNode, selector: string): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(selector)].filter(
    (element) => element.getClientRects().length > 0,
  );
}

/** Primeira cor de fundo opaca do elemento para cima. */
function background(element: Element): string {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color !== 'rgba(0, 0, 0, 0)') return color;
  }
  return getComputedStyle(document.body).backgroundColor;
}

function expectContrast(elements: HTMLElement[], what: string): void {
  expect(elements.length, what).toBeGreaterThan(0);
  for (const element of elements) {
    const ratio = contrastRatio(getComputedStyle(element).color, background(element));
    expect(ratio, `${what}: contraste`).toBeGreaterThanOrEqual(4.5);
  }
}

const isDesktop = (width: number) => width >= 1024;

describe.each(WIDTHS)('relatório mensal em $width px (#136)', (viewport) => {
  beforeEach(() => useViewport(viewport));
  afterEach(() => useTheme('light'));

  for (const theme of THEMES) {
    describe(`tema ${theme}`, () => {
      beforeEach(() => useTheme(theme));

      it('mês parcial: cabe na largura, legível e com contraste AA', async () => {
        const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));
        const main = query(root, 'main');

        expectNoHorizontalOverflow({ tela: main });
        expectReadableTitle(query(root, 'h1'));
        expectInsideViewport({
          'seletor de mês': query(root, 'select'),
          'botão salvar': buttonByText(root, 'Salvar câmbio e taxas'),
          ...Object.fromEntries(visible(root, 'input').map((field) => [field.id, field])),
        });
        expectContrast(visible(root, 'span.italic'), '"sem dado"');
        expectContrast(
          visible(root, 'span').filter((s) => s.textContent.trim() === 'Margem incompleta'),
          'selo "Margem incompleta"',
        );
        expectContrast(visible(root, '[data-testid="report-status"]'), 'selo do mês');
        expectContrast(visible(root, '[data-testid="report-warnings"] li'), 'avisos');
      });

      it('mês completo: tabela no desktop, cartões abaixo de 1024 px', async () => {
        const { root } = await render(() => Promise.resolve(FULL_REPORT));

        expectNoHorizontalOverflow({ tela: query(root, 'main') });
        expect(visible(root, 'table').length).toBe(isDesktop(viewport.width) ? 1 : 0);
        const cards = visible(root, '[data-testid="report-cards"] > li');
        expect(cards.length).toBe(isDesktop(viewport.width) ? 0 : 6);
        if (cards.length > 0) {
          expectInsideViewport(
            Object.fromEntries(cards.map((card, i) => [`cartão ${String(i)}`, card])),
          );
          // Duas colunas a partir de 640 px, para o rótulo ficar perto do valor (Ateliê).
          const columns = new Set(
            cards.map((card) => Math.round(card.getBoundingClientRect().left)),
          );
          expect(columns.size).toBe(viewport.width >= 640 ? 2 : 1);
        }
      });

      it('percentual da margem com no mínimo 12 px', async () => {
        const { root } = await render(() => Promise.resolve(FULL_REPORT));

        const percents = visible(root, 'span').filter((s) =>
          /^\d+(,\d+)?%$/.test(s.textContent.trim()),
        );
        expect(percents.length).toBeGreaterThan(0);
        for (const percent of percents) {
          expect(parseFloat(getComputedStyle(percent).fontSize)).toBeGreaterThanOrEqual(12);
        }
        expectContrast(percents, 'percentual da margem');
      });

      it('Total em destaque, como na tabela', async () => {
        const { root } = await render(() => Promise.resolve(FULL_REPORT));

        const total = isDesktop(viewport.width)
          ? required(root.querySelector<HTMLElement>('tfoot tr'))
          : query(root, '[data-testid="report-total-card"]');
        expect(Number(getComputedStyle(total).fontWeight)).toBeGreaterThanOrEqual(600);
        // Todos os valores e rótulos do Total, Margem inclusive, em negrito (Ateliê).
        for (const cell of total.querySelectorAll<HTMLElement>('th, td, dt, dd')) {
          expect(
            Number(getComputedStyle(cell).fontWeight),
            `peso de "${cell.textContent.trim()}"`,
          ).toBeGreaterThanOrEqual(600);
        }
      });

      it('alvos de toque de 44 px', async () => {
        const { root } = await render(() => Promise.resolve(FULL_REPORT));

        const targets = {
          'Voltar à conta': query(root, 'a[href="/account"]'),
          'seletor de mês': query(root, 'select'),
          'botão salvar': buttonByText(root, 'Salvar câmbio e taxas'),
          ...Object.fromEntries(visible(root, 'input').map((field) => [field.id, field])),
        };
        for (const [name, element] of Object.entries(targets)) {
          expect(element.getBoundingClientRect().height, name).toBeGreaterThanOrEqual(44);
        }
      });

      it('erro de validação e confirmação cabem na largura', async () => {
        const { fixture, root } = await render(() => Promise.resolve(FULL_REPORT));

        type(root, '#param-brlPerUsd', '0,5');
        buttonByText(root, 'Salvar câmbio e taxas').click();
        await settle(fixture);
        expectNoHorizontalOverflow({ tela: query(root, 'main') });
        expectContrast([query(root, '#param-brlPerUsd-error')], 'erro do campo');

        type(root, '#param-brlPerUsd', '5,04');
        buttonByText(root, 'Salvar câmbio e taxas').click();
        await settle(fixture);
        const dialog = query(root, '[role="dialog"]');
        expectInsideViewport({
          diálogo: dialog,
          Cancelar: buttonByText(dialog, 'Cancelar'),
          Substituir: buttonByText(dialog, 'Substituir'),
        });
        expectContrast([buttonByText(dialog, 'Substituir')], 'botão Substituir');
      });

      it.each([
        ['vazio', () => Promise.resolve(EMPTY_REPORT)],
        ['carregando', () => new Promise<never>(() => {})],
        ['erro', () => Promise.reject(new ApiRequestError('NETWORK_ERROR', 'x', 0))],
        ['403', () => Promise.reject(new ApiRequestError('FORBIDDEN', 'x', 403))],
      ] as const)('estado %s cabe na largura', async (_name, report) => {
        const { root } = await render(report);

        expectNoHorizontalOverflow({ tela: query(root, 'main') });
        const alert = root.querySelector<HTMLElement>('[role="alert"]');
        if (alert) expectContrast([alert], 'erro');
      });
    });
  }
});
