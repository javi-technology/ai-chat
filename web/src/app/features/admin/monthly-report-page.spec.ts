import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { MonthlyParameters, MonthlyReport } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { ReportsApi } from '../../core/reports/reports-api';
import { buttonByText, input, query, required, type } from '../../../testing/dom';
import { settle } from '../../../testing/fake-auth-gateway';
import { EMPTY_REPORT, FULL_REPORT, PARTIAL_REPORT } from '../../../testing/monthly-report';
import { MonthlyReportPage, REPORT_CLOCK } from './monthly-report-page';

/** 10 de dezembro de 2026, 12:00 em São Paulo. */
const NOW = new Date('2026-12-10T15:00:00Z');

type ReportFn = (month: string) => Promise<MonthlyReport>;
type SaveFn = (month: string, parameters: MonthlyParameters) => Promise<MonthlyParameters>;

function setup(report: ReportFn = () => Promise.resolve(PARTIAL_REPORT)) {
  const api = {
    report: vi.fn<ReportFn>(report),
    saveParameters: vi.fn<SaveFn>((_month, parameters) => Promise.resolve(parameters)),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ReportsApi, useValue: api },
      { provide: REPORT_CLOCK, useValue: () => NOW },
    ],
  });
  const fixture = TestBed.createComponent(MonthlyReportPage);
  const root = fixture.nativeElement as HTMLElement;
  return { api, fixture, root };
}

async function render(report?: ReportFn) {
  const context = setup(report);
  await settle(context.fixture);
  return context;
}

/** Texto com espaços normalizados. */
const text = (element: Element) => element.textContent.replace(/\s+/g, ' ').trim();

/** Linha da tabela (desktop) da linha do relatório. */
function tableRow(root: HTMLElement, label: string): HTMLTableRowElement {
  return required(
    [...root.querySelectorAll<HTMLTableRowElement>('tbody tr, tfoot tr')].find((tr) =>
      text(required(tr.querySelector('th'))).startsWith(label),
    ),
    `linha ${label}`,
  );
}

function select(root: HTMLElement): HTMLSelectElement {
  return required(root.querySelector<HTMLSelectElement>('select#report-month'), 'seletor de mês');
}

async function chooseMonth(
  fixture: { whenStable: () => Promise<unknown> },
  root: HTMLElement,
  month: string,
) {
  const field = select(root);
  field.value = month;
  field.dispatchEvent(new Event('change'));
  await settle(fixture);
}

async function submit(fixture: { whenStable: () => Promise<unknown> }, root: HTMLElement) {
  buttonByText(root, 'Salvar câmbio e taxas').click();
  await settle(fixture);
}

describe('MonthlyReportPage (#136)', () => {
  it('abre no mês atual de São Paulo, com os meses anteriores no seletor', async () => {
    const { api, root } = await render();

    expect(api.report).toHaveBeenCalledWith('2026-12');
    const options = [...select(root).options];
    expect(options[0]).toMatchObject({ value: '2026-12', text: 'dezembro de 2026' });
    expect(options[1]?.value).toBe('2026-11');
    expect(select(root).value).toBe('2026-12');
    expect(query(root, 'label[for="report-month"]').textContent).toContain('Mês');
  });

  it('mostra o carregamento enquanto o relatório não chega', async () => {
    const { fixture, root } = setup(() => new Promise(() => {}));
    await settle(fixture);

    const region = query(root, '[data-testid="report"]');
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(text(query(region, '[role="status"]'))).toBe(
      'Carregando o relatório de dezembro de 2026…',
    );
  });

  it('mostra custo, receita e margem por linha, com os nomes das linhas', async () => {
    const { root } = await render(() => Promise.resolve(FULL_REPORT));

    for (const label of ['Free', 'Plus', 'Pro', 'Sem plano', 'Recargas', 'Total']) {
      expect(tableRow(root, label)).toBeTruthy();
    }
    const plus = text(tableRow(root, 'Plus'));
    expect(plus).toContain('US$ 98,765');
    expect(plus).toContain('R$ 562,66');
    expect(plus).toContain('R$ 3.000,00');
    expect(plus).toContain('R$ 2.137,64');
    expect(plus).toContain('71,25%');
    // Zero de fato aparece como zero.
    expect(text(tableRow(root, 'Recargas'))).toContain('US$ 0,00');
  });

  it('valor ausente aparece como "sem dado", nunca como zero', async () => {
    const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));

    const plus = text(tableRow(root, 'Plus'));
    expect(plus).toContain('sem dado');
    expect(plus).not.toContain('R$ 0,00');
    expect(text(root)).toContain('“sem dado”');
  });

  it('sinaliza a margem incompleta com texto, não só com cor', async () => {
    const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));

    expect(text(tableRow(root, 'Plus'))).toContain('Margem incompleta');
    expect(text(tableRow(root, 'Total'))).toContain('Margem incompleta');
    expect(text(tableRow(root, 'Pro'))).not.toContain('Margem incompleta');
  });

  it('traduz os avisos com a contagem, sem códigos', async () => {
    const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));

    const warnings = query(root, '[data-testid="report-warnings"]');
    expect(text(warnings)).toContain('O mês ainda não terminou');
    expect(text(warnings)).toContain('3 consumos do mês aguardam o acerto');
    expect(text(warnings)).toContain('1 pagamento sem valor em reais');
    expect(text(warnings)).toContain('2 registros malformados');
    expect(text(warnings)).not.toMatch(/_/);
  });

  it('mostra os avisos de atenção antes dos informativos (Ateliê)', async () => {
    const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));

    const items = [...query(root, '[data-testid="report-warnings"]').querySelectorAll('li')].map(
      (li) => text(li),
    );
    expect(items.map((item) => item.split(':')[0])).toEqual([
      'Atenção',
      'Atenção',
      'Informativo',
      'Informativo',
    ]);
  });

  it('marca o mês parcial', async () => {
    const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));

    expect(text(query(root, '[data-testid="report-status"]'))).toContain('Mês em andamento');
  });

  it('avisa quando câmbio e taxas do mês não foram lançados', async () => {
    const { root } = await render(() => Promise.resolve(PARTIAL_REPORT));

    expect(text(query(root, '[data-testid="parameters-missing"]'))).toContain(
      'Câmbio e taxas de dezembro de 2026 ainda não foram lançados',
    );
  });

  it('mês completo não mostra avisos nem falta de parâmetros', async () => {
    const { root } = await render(() => Promise.resolve(FULL_REPORT));

    expect(root.querySelector('[data-testid="report-warnings"]')).toBeNull();
    expect(root.querySelector('[data-testid="parameters-missing"]')).toBeNull();
    expect(root.querySelector('[data-testid="report-status"]')).toBeNull();
  });

  it('mês sem custo nem receita mostra o estado vazio', async () => {
    const { root } = await render(() => Promise.resolve(EMPTY_REPORT));

    expect(text(query(root, '[data-testid="report-empty"]'))).toContain(
      'Nenhum custo ou receita registrado',
    );
    // Só a mensagem e o formulário, sem as linhas zeradas (Ateliê).
    expect(root.querySelector('table')).toBeNull();
    expect(root.querySelector('[data-testid="report-cards"]')).toBeNull();
    expect(root.querySelector('form')).not.toBeNull();
  });

  it('troca de mês carrega o relatório dele', async () => {
    const { api, fixture, root } = await render();

    await chooseMonth(fixture, root, '2026-11');

    expect(api.report).toHaveBeenLastCalledWith('2026-11');
  });

  it('descarta a resposta atrasada de um mês que já não está escolhido', async () => {
    let resolveOld: (report: MonthlyReport) => void = () => {};
    const { api, fixture, root } = setup((month) =>
      month === '2026-12'
        ? new Promise((resolve) => {
            resolveOld = resolve;
          })
        : Promise.resolve(FULL_REPORT),
    );
    await settle(fixture);
    await chooseMonth(fixture, root, '2026-11');
    resolveOld(PARTIAL_REPORT);
    await settle(fixture);

    expect(api.report).toHaveBeenCalledTimes(2);
    expect(root.querySelector('[data-testid="report-warnings"]')).toBeNull();
  });

  it('erro de rede mostra a mensagem e deixa tentar de novo', async () => {
    const report = vi
      .fn<ReportFn>()
      .mockRejectedValueOnce(new ApiRequestError('NETWORK_ERROR', 'x', 0))
      .mockResolvedValue(FULL_REPORT);
    const { api, fixture, root } = await render(report);

    const alert = query(root, '[role="alert"]');
    expect(text(alert)).toContain('Não foi possível carregar o relatório');
    buttonByText(root, 'Tentar de novo').click();
    await settle(fixture);

    expect(api.report).toHaveBeenCalledTimes(2);
    expect(tableRow(root, 'Plus')).toBeTruthy();
  });

  it('403 mostra que a página é só para administradores, sem tentar de novo', async () => {
    const { root } = await render(() =>
      Promise.reject(new ApiRequestError('FORBIDDEN', 'Acesso restrito.', 403)),
    );

    expect(text(query(root, '[role="alert"]'))).toContain('só para administradores');
    expect(text(query(root, '[role="alert"]'))).toContain(
      'Se você é administrador, saia e entre de novo para atualizar a permissão.',
    );
    expect(root.querySelector('select#report-month')).toBeNull();
    expect(root.querySelector('form')).toBeNull();
    expect([...root.querySelectorAll('button')].map((b) => text(b))).not.toContain(
      'Tentar de novo',
    );
  });

  it('401 pede para entrar de novo', async () => {
    const { root } = await render(() =>
      Promise.reject(new ApiRequestError('UNAUTHENTICATED', 'Sessão inválida.', 401)),
    );

    expect(text(query(root, '[role="alert"]'))).toContain('Sua sessão expirou');
    expect(query(root, 'a[href="/login"]')).toBeTruthy();
  });

  describe('câmbio e taxas', () => {
    it('preenche o formulário com o que o mês tem lançado', async () => {
      const { root } = await render(() => Promise.resolve(FULL_REPORT));

      expect(input(root, '#param-brlPerUsd').value).toBe('5,40');
      expect(input(root, '#param-openrouterFee').value).toBe('5,5');
      expect(input(root, '#param-paymentFee').value).toBe('3,99');
      expect(input(root, '#param-tax').value).toBe('6');
      expect(input(root, '#param-brlPerUsd').inputMode).toBe('decimal');
    });

    it('aplica a máscara pt-BR enquanto digita', async () => {
      const { fixture, root } = await render();

      type(root, '#param-brlPerUsd', '5.4a');
      await settle(fixture);

      expect(input(root, '#param-brlPerUsd').value).toBe('5,4');
    });

    it('grava na escala inteira, com zero como zero e vazio como "sem dado"', async () => {
      const { api, fixture, root } = await render();

      type(root, '#param-brlPerUsd', '5,4321');
      type(root, '#param-openrouterFee', '0');
      type(root, '#param-tax', '6,5');
      await submit(fixture, root);

      expect(api.saveParameters).toHaveBeenCalledWith('2026-12', {
        brlPerUsdE4: 54_321,
        openrouterFeeBps: 0,
        paymentFeeBps: null,
        taxBps: 650,
      });
    });

    it('anuncia o sucesso e recarrega o relatório', async () => {
      const { api, fixture, root } = await render();

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);

      const status = query(root, '[data-testid="parameters-status"]');
      expect(status.getAttribute('role')).toBe('status');
      expect(text(status)).toContain('Câmbio e taxas de dezembro de 2026 salvos');
      expect(api.report).toHaveBeenCalledTimes(2);
    });

    it('recusa valor fora da regra, sem chamar a API, e aponta o campo', async () => {
      const { api, fixture, root } = await render();

      type(root, '#param-brlPerUsd', '0,5');
      type(root, '#param-tax', '101');
      await submit(fixture, root);

      expect(api.saveParameters).not.toHaveBeenCalled();
      const rate = input(root, '#param-brlPerUsd');
      expect(rate.getAttribute('aria-invalid')).toBe('true');
      const describedBy = required(rate.getAttribute('aria-describedby'));
      expect(
        text(required(root.ownerDocument.getElementById(describedBy.split(' ').at(-1) ?? ''))),
      ).toBe('Informe um câmbio entre R$ 1,00 e R$ 100,00.');
      expect(input(root, '#param-tax').getAttribute('aria-invalid')).toBe('true');
      expect(root.ownerDocument.activeElement).toBe(rate);
    });

    it('mostra o erro da API no formulário', async () => {
      const { api, fixture, root } = await render();
      api.saveParameters.mockRejectedValue(
        new ApiRequestError('INVALID_REQUEST', 'Dados inválidos. Confira e tente de novo.', 400),
      );

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);

      const alert = query(root, '[data-testid="parameters-error"]');
      expect(alert.getAttribute('role')).toBe('alert');
      expect(text(alert)).toContain('Dados inválidos');
    });

    it('trava o botão enquanto salva', async () => {
      const { api, fixture, root } = await render();
      api.saveParameters.mockReturnValue(new Promise(() => {}));

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);

      // Continua focável (Ateliê): aria-disabled, com o motivo ligado.
      const button = buttonByText(root, 'Salvando…');
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      const reason = required(button.getAttribute('aria-describedby'));
      expect(text(query(root, `#${reason}`))).toContain('Salvando');
    });

    it('pede confirmação antes de sobrescrever um mês já lançado', async () => {
      const { api, fixture, root } = await render(() => Promise.resolve(FULL_REPORT));

      type(root, '#param-brlPerUsd', '5,50');
      await submit(fixture, root);

      expect(api.saveParameters).not.toHaveBeenCalled();
      const dialog = query(root, '[role="dialog"]');
      expect(text(dialog)).toContain('Substituir o câmbio e as taxas de dezembro de 2026?');
      // Só o que muda, com o valor atual e o novo (Ateliê).
      const changes = [...dialog.querySelectorAll('li')].map((li) => text(li));
      expect(changes).toEqual(['Câmbio (R$ por US$): 5,40 → 5,50']);
      buttonByText(dialog, 'Substituir');
      buttonByText(root, 'Substituir').click();
      await settle(fixture);

      expect(api.saveParameters).toHaveBeenCalledWith(
        '2026-12',
        expect.objectContaining({ brlPerUsdE4: 55_000 }),
      );
      expect(root.querySelector('[role="dialog"]')).toBeNull();
    });

    it('cancelar a confirmação não grava', async () => {
      const { api, fixture, root } = await render(() => Promise.resolve(FULL_REPORT));

      await submit(fixture, root);
      buttonByText(query(root, '[role="dialog"]'), 'Cancelar').click();
      await settle(fixture);

      expect(api.saveParameters).not.toHaveBeenCalled();
      expect(root.querySelector('[role="dialog"]')).toBeNull();
    });
  });
  describe('gravação em voo (Prumo)', () => {
    /** Promessa que o teste resolve quando quiser. */
    function deferred<T>() {
      let resolve: (value: T) => void = () => {};
      const promise = new Promise<T>((ok) => {
        resolve = ok;
      });
      return { promise, resolve };
    }

    it('cada mês fica bloqueado até a própria gravação terminar, com sucesso ou erro (Lupa)', async () => {
      const december = deferred<MonthlyParameters>();
      let failNovember: (error: Error) => void = () => {};
      const november = new Promise<MonthlyParameters>((_ok, fail) => {
        failNovember = fail;
      });
      const { api, fixture, root } = await render();
      api.saveParameters.mockImplementation((month) =>
        month === '2026-12' ? december.promise : november,
      );
      const saveButton = () =>
        required(root.querySelector<HTMLButtonElement>('form button[type="submit"]'));

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);
      await chooseMonth(fixture, root, '2026-11');
      type(root, '#param-brlPerUsd', '5,10');
      await submit(fixture, root);
      await chooseMonth(fixture, root, '2026-12');

      // Dezembro continua pendente: bloqueado, sem gravação concorrente.
      expect(saveButton().getAttribute('aria-disabled')).toBe('true');
      expect(text(saveButton())).toBe('Salvando…');
      saveButton().click();
      await settle(fixture);
      expect(api.saveParameters).toHaveBeenCalledTimes(2);

      // Novembro falha: só ele é liberado.
      failNovember(new ApiRequestError('NETWORK_ERROR', 'x', 0));
      await settle(fixture);
      expect(saveButton().getAttribute('aria-disabled')).toBe('true');
      await chooseMonth(fixture, root, '2026-11');
      expect(saveButton().getAttribute('aria-disabled')).toBeNull();
      await chooseMonth(fixture, root, '2026-12');
      expect(saveButton().getAttribute('aria-disabled')).toBe('true');

      // Dezembro termina (gravação e recarga): liberado.
      december.resolve(PARTIAL_REPORT.parameters);
      await settle(fixture);
      expect(saveButton().getAttribute('aria-disabled')).toBeNull();
      expect(text(saveButton())).toBe('Salvar câmbio e taxas');
    });

    it('segue salvando até a recarga voltar e não apaga o que foi digitado nela', async () => {
      const reload = deferred<MonthlyReport>();
      const report = vi
        .fn<ReportFn>()
        .mockResolvedValueOnce(PARTIAL_REPORT)
        .mockReturnValueOnce(reload.promise);
      const { fixture, root } = await render(report);

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);
      // Gravou; a recarga ainda não voltou e o admin digita outro campo.
      expect(buttonByText(root, 'Salvando…').getAttribute('aria-disabled')).toBe('true');
      type(root, '#param-tax', '7');
      reload.resolve({
        ...PARTIAL_REPORT,
        parameters: { ...PARTIAL_REPORT.parameters, brlPerUsdE4: 54_000 },
      });
      await settle(fixture);

      expect(input(root, '#param-tax').value).toBe('7');
      expect(input(root, '#param-brlPerUsd').value).toBe('5,40');
      expect(buttonByText(root, 'Salvar câmbio e taxas').getAttribute('aria-disabled')).toBeNull();
    });

    it('troca de mês com a gravação em voo não mostra "Salvando" no mês novo', async () => {
      const save = deferred<MonthlyParameters>();
      const { api, fixture, root } = await render();
      api.saveParameters.mockReturnValue(save.promise);

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);
      await chooseMonth(fixture, root, '2026-11');

      const button = buttonByText(root, 'Salvar câmbio e taxas');
      expect(button.getAttribute('aria-disabled')).toBeNull();
      expect(text(root)).not.toContain('Salvando os valores de novembro de 2026');

      save.resolve(PARTIAL_REPORT.parameters);
      await settle(fixture);
      expect(buttonByText(root, 'Salvar câmbio e taxas').getAttribute('aria-disabled')).toBeNull();
    });

    it('a máscara só reescreve o campo quando muda o texto, sem mover o cursor', async () => {
      const { fixture } = await render();
      const page = fixture.componentInstance as unknown as {
        fields: readonly unknown[];
        onInput: (field: unknown, event: Event) => void;
      };
      // Alvo fora do DOM: só a escrita do componente conta, não a do binding.
      let value = '5,4';
      const writes: string[] = [];
      const target = {
        get value() {
          return value;
        },
        set value(next: string) {
          writes.push(next);
          value = next;
        },
      };
      const event = { target } as unknown as Event;

      page.onInput(page.fields[0], event);
      expect(writes).toEqual([]);

      value = '5.4a';
      page.onInput(page.fields[0], event);
      expect(writes).toEqual(['5,4']);
    });
  });

  describe('acessibilidade e estados do formulário', () => {
    const IDS = ['param-brlPerUsd', 'param-openrouterFee', 'param-paymentFee', 'param-tax'];

    it('cada campo tem rótulo e dica ligados por id', async () => {
      const { root } = await render();

      for (const id of IDS) {
        expect(query(root, `label[for="${id}"]`).textContent.trim().length, id).toBeGreaterThan(0);
        const field = input(root, `#${id}`);
        expect(field.getAttribute('aria-describedby'), id).toBe(`${id}-hint`);
        expect(field.getAttribute('aria-invalid'), id).toBeNull();
        expect(query(root, `#${id}-hint`).textContent.trim().length, id).toBeGreaterThan(0);
      }
    });

    it('corrigir o campo e salvar de novo tira o erro', async () => {
      const { api, fixture, root } = await render();

      type(root, '#param-brlPerUsd', '0,5');
      await submit(fixture, root);
      type(root, '#param-brlPerUsd', '5,4');
      await submit(fixture, root);

      const rate = input(root, '#param-brlPerUsd');
      expect(rate.getAttribute('aria-invalid')).toBeNull();
      expect(rate.getAttribute('aria-describedby')).toBe('param-brlPerUsd-hint');
      expect(root.querySelector('#param-brlPerUsd-error')).toBeNull();
      expect(api.saveParameters).toHaveBeenCalledTimes(1);
    });

    it('o status começa vazio e fica no DOM para o leitor de tela anunciar', async () => {
      const { root } = await render();

      const status = query(root, '[data-testid="parameters-status"]');
      expect(status.getAttribute('role')).toBe('status');
      expect(text(status)).toBe('');
    });

    it('dois cliques seguidos gravam uma vez só', async () => {
      const { api, fixture, root } = await render();
      api.saveParameters.mockReturnValue(new Promise(() => {}));

      type(root, '#param-brlPerUsd', '5,40');
      const form = query(root, 'form');
      form.dispatchEvent(new Event('submit'));
      form.dispatchEvent(new Event('submit'));
      await settle(fixture);

      expect(api.saveParameters).toHaveBeenCalledTimes(1);
    });

    it('salvar não esconde o relatório nem limpa o formulário', async () => {
      // A recarga fica pendente: o estado medido é o da janela entre gravar e recarregar.
      const report = vi
        .fn<ReportFn>()
        .mockResolvedValueOnce(PARTIAL_REPORT)
        .mockReturnValueOnce(new Promise(() => {}));
      const { api, fixture, root } = await render(report);

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);
      expect(api.report).toHaveBeenCalledTimes(2);

      expect(query(root, '[data-testid="report"]').getAttribute('aria-busy')).toBeNull();
      expect(input(root, '#param-brlPerUsd').value).toBe('5,40');
    });

    it('trocar de mês limpa o aviso de sucesso e carrega os valores do outro mês', async () => {
      const { fixture, root } = await render((month) =>
        Promise.resolve(month === '2026-11' ? FULL_REPORT : PARTIAL_REPORT),
      );

      type(root, '#param-tax', '6');
      await submit(fixture, root);
      await chooseMonth(fixture, root, '2026-11');

      expect(text(query(root, '[data-testid="parameters-status"]'))).toBe('');
      expect(input(root, '#param-brlPerUsd').value).toBe('5,40');
    });

    it('trocar de mês com erro de validação tira o erro', async () => {
      const { fixture, root } = await render();

      type(root, '#param-tax', '101');
      await submit(fixture, root);
      await chooseMonth(fixture, root, '2026-11');

      expect(input(root, '#param-tax').getAttribute('aria-invalid')).toBeNull();
    });

    it('gravação que termina depois da troca de mês não anuncia o mês antigo', async () => {
      let finish: (parameters: MonthlyParameters) => void = () => {};
      const { api, fixture, root } = await render();
      api.saveParameters.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);
      await chooseMonth(fixture, root, '2026-11');
      finish(PARTIAL_REPORT.parameters);
      await settle(fixture);

      expect(text(query(root, '[data-testid="parameters-status"]'))).toBe('');
    });

    it('mês com só um campo lançado também pede confirmação', async () => {
      const { api, fixture, root } = await render(() =>
        Promise.resolve({
          ...PARTIAL_REPORT,
          parameters: { ...PARTIAL_REPORT.parameters, taxBps: 0 },
        }),
      );

      await submit(fixture, root);

      expect(api.saveParameters).not.toHaveBeenCalled();
      expect(root.querySelector('[role="dialog"]')).not.toBeNull();
    });

    it('a confirmação mostra "sem dado" no campo esvaziado', async () => {
      const { fixture, root } = await render(() => Promise.resolve(FULL_REPORT));

      type(root, '#param-tax', '');
      type(root, '#param-openrouterFee', '0');
      await submit(fixture, root);

      const changes = [...query(root, '[role="dialog"]').querySelectorAll('li')].map((li) =>
        text(li),
      );
      expect(changes).toEqual(['Taxa da OpenRouter: 5,5% → 0%', 'Impostos: 6% → sem dado']);
    });

    it('a confirmação abre com foco no Cancelar e fecha no Escape sem gravar', async () => {
      const { api, fixture, root } = await render(() => Promise.resolve(FULL_REPORT));

      await submit(fixture, root);
      const dialog = query(root, '[role="dialog"]');
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(root.ownerDocument.activeElement).toBe(buttonByText(dialog, 'Cancelar'));
      root.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await settle(fixture);

      expect(root.querySelector('[role="dialog"]')).toBeNull();
      expect(api.saveParameters).not.toHaveBeenCalled();
    });

    it('o seletor de mês tem rótulo e oferece 24 meses', async () => {
      const { root } = await render();

      expect(select(root).options).toHaveLength(24);
      expect(select(root).options[23]?.value).toBe('2025-01');
    });

    it('403 ao salvar mostra a mensagem da API', async () => {
      const { api, fixture, root } = await render();
      api.saveParameters.mockRejectedValue(
        new ApiRequestError('FORBIDDEN', 'Acesso restrito a administradores do javi-chat.', 403),
      );

      type(root, '#param-brlPerUsd', '5,40');
      await submit(fixture, root);

      expect(text(query(root, '[data-testid="parameters-error"]'))).toContain(
        'Acesso restrito a administradores',
      );
    });
  });
});
