import { TestBed } from '@angular/core/testing';
import { commands, page } from 'vitest/browser';
import { provideRouter } from '@angular/router';
import type { BillingStatus, CatalogResponse } from '@ai-chat/shared';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import { ChatData, type ChatMessageView } from '../../core/chat/chat-data';
import { buttonByText, query, required } from '../../../testing/dom';
import { FakeAuthGateway, settle } from '../../../testing/fake-auth-gateway';
import { FakeChatData } from '../../../testing/fake-chat-data';
import {
  THEMES,
  VIEWPORTS,
  contrastRatio,
  expectInsideViewport,
  expectNoHorizontalOverflow,
  expectReadableTitle,
  touchTarget,
  useTheme,
  useViewport,
} from '../../../testing/layout';
import { ChatPage } from './chat-page';

/** Saldo largo: seis dígitos e casa decimal, `123.456,7 pontos`. */
const BALANCE = 123_456_700_000;

const CATALOG: CatalogResponse = {
  planId: 'pro',
  balance: { availableMicropoints: BALANCE, nextExpiration: null },
  freeModels: null,
  models: (['claude', 'gpt', 'gemini'] as const).flatMap((brand) =>
    [1_234_560_000, 20_500_000, 350_000].map((indicativeMicropoints, index) => ({
      id: `${brand}-${String(index)}`,
      brand,
      indicativeMicropoints,
      contextTokens: 200_000,
      acceptsImages: true,
    })),
  ),
};

const LONG_WORD = 'https://example.com/' + 'caminho-sem-espaco/'.repeat(12);
const LONG_TITLE = 'Planejamento da viagem de férias com a família inteira para o litoral';

/** Conversa longa com tudo o que costuma alargar a tela. */
const LONG_CONVERSATION: ChatMessageView[] = Array.from({ length: 12 }, (_, i) => [
  message(`u${String(i)}`, 'user', `Veja este endereço: ${LONG_WORD}`),
  message(
    `a${String(i)}`,
    'assistant',
    [
      `# Título com ${'palavra'.repeat(12)}`,
      `Texto com [link](${LONG_WORD}) e \`${'codigo_em_linha_'.repeat(8)}\`.`,
      '```ts\n' + 'const linhaMuitoLonga = 1; '.repeat(10) + '\n```',
      '| Coluna A | Coluna B | Coluna C | Coluna D | Coluna E |\n|---|---|---|---|---|\n' +
        `| ${Array(5).fill('conteúdo-da-célula').join(' | ')} |`,
    ].join('\n\n'),
  ),
]).flat();

function message(id: string, role: ChatMessageView['role'], content: string): ChatMessageView {
  return { id, role, content, status: 'complete' };
}

/** Assinante Pro com a cobrança ligada: o botão do plano aparece no painel (#113). */
const BILLING: BillingStatus = {
  enabled: true,
  planId: 'pro',
  planSource: 'stripe',
  plans: [],
  subscription: null,
};

/** No Free com a cobrança ligada, o botão vira "Ver planos". */
const FREE_BILLING: BillingStatus = { ...BILLING, planId: 'free', planSource: 'free' };

async function render(
  billing: BillingStatus = BILLING,
  loadBilling: () => Promise<BillingStatus> = () => Promise.resolve(billing),
  loadCatalog: () => Promise<CatalogResponse> = () => Promise.resolve(CATALOG),
) {
  const data = new FakeChatData();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ChatData, useValue: data },
      { provide: ChatApi, useValue: { catalog: loadCatalog } },
      { provide: BillingApi, useValue: { status: loadBilling } },
    ],
  });
  const fixture = TestBed.createComponent(ChatPage);
  const update = () => settle(fixture);
  await update();
  const root = fixture.nativeElement as HTMLElement;

  data.balance$.next(BALANCE);
  data.nextExpiration$.next({
    micropoints: 1_000_000_000,
    expiresAt: new Date('2027-03-05T15:00:00Z'),
  });
  data.conversations$.next([{ id: 'c1', title: LONG_TITLE, updatedAt: new Date() }]);
  await update();
  return { data, root, update };
}

/** Promessa que o teste resolve ou rejeita quando quiser. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { load: () => promise, resolve, reject };
}

/** `#rrggbb` em `rgb(r, g, b)`, o formato do `contrastRatio`. */
function hexToRgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

/**
 * Carrega o `favicon.svg` de verdade na logo: o servidor do teste não serve o
 * `public/`, então o arquivo é lido do disco (caminho relativo a `web/`, onde o
 * runner roda) e vira data URL. Devolve a cor da
 * tile (o `rect` de fundo do símbolo).
 */
async function loadRealLogo(logo: HTMLImageElement): Promise<string> {
  const svg = await commands.readFile('public/favicon.svg');
  logo.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  await logo.decode();
  const tile = new DOMParser()
    .parseFromString(svg, 'image/svg+xml')
    .querySelector('rect')
    ?.getAttribute('fill');
  return hexToRgb(required(tile, 'cor da tile'));
}

/** Contêineres que não podem ter conteúdo mais largo que eles. */
function containers(root: HTMLElement) {
  return {
    'coluna do chat': query(root, 'main'),
    cabeçalho: query(root, 'main > header'),
    mensagens: query(root, '[role="log"]'),
    compositor: query(root, 'main > form'),
    'ações do compositor': query(root, '[data-testid="composer-actions"]'),
    // Encolhido demais, o seletor corta o nome do modelo com reticências.
    'nome do modelo escolhido': query(root, '[role="combobox"] > span'),
  };
}

function controls(root: HTMLElement) {
  return {
    saldo: query(root, '[data-testid="balance"]'),
    'campo da mensagem': query(root, 'textarea'),
    'botão Anexar imagem': query(root, 'button[aria-label="Anexar imagem"]'),
    'seletor de modelos': query(root, '[role="combobox"]'),
    'custo indicativo': query(root, '[data-testid="indicative-cost"]'),
    'botão Enviar': buttonByText(root, 'Enviar'),
  };
}

describe.each(VIEWPORTS)('chat em $width px', (viewport) => {
  beforeEach(async () => {
    // A dica do botão do plano (#113) fica no localStorage: cada teste começa limpo.
    localStorage.clear();
    await useViewport(viewport);
  });
  afterEach(async () => {
    localStorage.clear();
    await useTheme('light');
  });

  it('conversa longa cabe na largura, com o compositor inteiro', async () => {
    const { data, root, update } = await render();
    buttonByText(root, LONG_TITLE).click();
    await update();
    required(data.messages$.get('c1')).next(LONG_CONVERSATION);
    await update();

    const articles = root.querySelectorAll('[role="log"] article');
    expect(articles).toHaveLength(LONG_CONVERSATION.length);
    expectNoHorizontalOverflow(containers(root));
    expectInsideViewport({
      ...controls(root),
      'mensagem do usuário': required(articles[0]),
      resposta: required(articles[1]),
    });
  });

  it('seletor de modelos aberto cabe inteiro na largura', async () => {
    const { root, update } = await render();
    query(root, '[role="combobox"]').click();
    await update();

    const list = query(root, '[role="listbox"]');
    const options = list.querySelectorAll('[role="option"]');
    expect(options).toHaveLength(CATALOG.models.length);
    expectNoHorizontalOverflow({ ...containers(root), 'lista de modelos': list });
    expectInsideViewport({
      ...controls(root),
      'painel de modelos': required(list.parentElement),
      'opção de modelo': required(options[0]),
    });
  });

  it('painel de conversas e detalhe da expiração cabem na largura', async () => {
    const { root, update } = await render();
    const toggle = buttonByText(root, 'Conversas');
    // No desktop o painel é coluna fixa e o botão some.
    if (toggle.offsetWidth > 0) toggle.click();
    await update();
    const panel = query(root, 'aside');
    expectNoHorizontalOverflow({ ...containers(root), 'painel de conversas': panel });
    expectInsideViewport({
      'painel de conversas': panel,
      'botão Apagar': query(panel, `button[aria-label="Apagar ${LONG_TITLE}"]`),
    });

    query(root, '[data-testid="balance-expiration-toggle"]').click();
    await update();
    expectNoHorizontalOverflow(containers(root));
    expectInsideViewport({ expiração: query(root, '[data-testid="balance-expiration"]') });
  });

  const planCases = (
    [
      ['Plano Pro', BILLING],
      ['Ver planos', FREE_BILLING],
    ] as const
  ).flatMap(([label, billing]) => THEMES.map((theme) => ({ label, billing, theme })));

  describe.each(planCases)(
    'topo do painel com "$label", no tema $theme',
    ({ label, billing, theme }) => {
      it('logo, nome e Minha conta numa linha e o botão do plano legível logo abaixo', async () => {
        await useTheme(theme);
        const { root, update } = await render(billing);
        const toggle = buttonByText(root, 'Conversas');
        if (toggle.offsetWidth > 0) toggle.click();
        await update();

        const panel = query(root, 'aside');
        const logo = query(panel, 'img[src="favicon.svg"]');
        const name = query(panel, '[data-testid="app-name"]');
        const account = query(panel, 'a[href="/account"]');
        const plan = query(panel, '[data-testid="plan-link"]');
        const newChat = buttonByText(panel, 'Novo chat');
        const planLabel = query(plan, '[data-testid="plan-label"]');
        expect(planLabel.textContent.trim()).toBe(label);
        // Rótulo inteiro, opaco e com contraste AA nos dois temas.
        expectReadableTitle(planLabel);

        expectNoHorizontalOverflow({ ...containers(root), 'painel de conversas': panel });
        expectInsideViewport({
          logo,
          'nome javi-chat': name,
          'Minha conta': account,
          'botão do plano': plan,
          'Novo chat': newChat,
        });
        // Tamanho fixo pelo CSS: a logo não cresce nem some, carregada ou não (o
        // servidor do teste não serve o `public/`).
        expect(logo.getBoundingClientRect().width).toBe(24);
        expect(logo.getBoundingClientRect().height).toBe(24);

        // Logo, nome e Minha conta na mesma linha, sem quebrar o nome.
        const row = required(name.parentElement?.parentElement).getBoundingClientRect();
        for (const [label, element] of Object.entries({ logo, 'Minha conta': account })) {
          const box = element.getBoundingClientRect();
          expect.soft(box.top, `${label} na linha do nome`).toBeGreaterThanOrEqual(row.top - 0.5);
          expect
            .soft(box.bottom, `${label} na linha do nome`)
            .toBeLessThanOrEqual(row.bottom + 0.5);
        }
        expect(name.scrollWidth, 'nome inteiro').toBeLessThanOrEqual(name.clientWidth);
        expect(logo.getBoundingClientRect().right).toBeLessThanOrEqual(
          name.getBoundingClientRect().left,
        );

        // O botão do plano fica entre a marca e Novo chat, com alvo de 44 px.
        const planBox = plan.getBoundingClientRect();
        expect(planBox.top).toBeGreaterThanOrEqual(row.bottom);
        expect(planBox.bottom).toBeLessThanOrEqual(newChat.getBoundingClientRect().top);
        expect(planBox.height, 'altura do alvo').toBeGreaterThanOrEqual(44);
        expect(planBox.width, 'largura do alvo').toBeGreaterThanOrEqual(44);
        // Separado da marca: o botão não parece parte do nome.
        expect(planBox.top - row.bottom, 'respiro abaixo da marca').toBeGreaterThanOrEqual(8);
        // Alinhado ao conteúdo do menu: mesma margem esquerda de Novo chat.
        expect(planBox.left).toBeCloseTo(newChat.getBoundingClientRect().left, 0);
      });
    },
  );

  it('Novo chat não muda de lugar quando o status da cobrança chega', async () => {
    let resolve: (status: BillingStatus) => void = () => undefined;
    const pending = new Promise<BillingStatus>((r) => (resolve = r));
    const { root, update } = await render(BILLING, () => pending);
    const toggle = buttonByText(root, 'Conversas');
    if (toggle.offsetWidth > 0) toggle.click();
    await update();

    const newChat = buttonByText(query(root, 'aside'), 'Novo chat');
    const before = newChat.getBoundingClientRect().top;
    expect(root.querySelector('[data-testid="plan-link"]')).toBeNull();

    resolve(BILLING);
    await update();
    expect(query(root, '[data-testid="plan-link"]')).toBeTruthy();
    expect(newChat.getBoundingClientRect().top).toBe(before);
  });

  describe('status e catálogo fora de ordem (#113)', () => {
    /** Plus por concessão: cobrança desligada, plano pago. */
    const PLUS_MANUAL: BillingStatus = {
      ...BILLING,
      enabled: false,
      planId: 'plus',
      planSource: 'manual',
    };
    const unavailable = () => new Error('503 BILLING_UNAVAILABLE');

    /** Abre o painel com a dica "shown" da última visita e as duas respostas pendentes. */
    async function renderPending() {
      localStorage.setItem('javi-chat.plan-link.ana', 'shown');
      const billing = deferred<BillingStatus>();
      const catalog = deferred<CatalogResponse>();
      const view = await render(PLUS_MANUAL, billing.load, catalog.load);
      const toggle = buttonByText(view.root, 'Conversas');
      if (toggle.offsetWidth > 0) toggle.click();
      await view.update();
      const newChat = buttonByText(query(view.root, 'aside'), 'Novo chat');
      const top = () => newChat.getBoundingClientRect().top;
      const link = () => view.root.querySelector('[data-testid="plan-link"]');
      return { ...view, billing, catalog, top, link, reserved: top() };
    }

    it('status falha antes do catálogo: a reserva fica até o catálogo dizer Plus', async () => {
      const { billing, catalog, update, top, link, reserved } = await renderPending();

      billing.reject(unavailable());
      await update();
      expect(top(), 'depois da falha do status').toBe(reserved);
      expect(link()).toBeNull();

      catalog.resolve({ ...CATALOG, planId: 'plus' });
      await update();
      expect(top(), 'depois do catálogo').toBe(reserved);
      expect(link()?.textContent).toContain('Plano Plus');
    });

    it('catálogo antes do status que falha: Novo chat não se move', async () => {
      const { billing, catalog, update, top, link, reserved } = await renderPending();

      catalog.resolve({ ...CATALOG, planId: 'plus' });
      await update();
      expect(top(), 'depois do catálogo').toBe(reserved);

      billing.reject(unavailable());
      await update();
      expect(top(), 'depois da falha do status').toBe(reserved);
      expect(link()?.textContent).toContain('Plano Plus');
    });

    it('status e catálogo falham: a reserva sai, sem botão', async () => {
      const { billing, catalog, update, top, link, reserved, root } = await renderPending();

      billing.reject(unavailable());
      await update();
      expect(top(), 'só o status falhou').toBe(reserved);

      catalog.reject(unavailable());
      await update();
      expect(link()).toBeNull();
      expect(root.querySelector('[data-testid="plan-link-placeholder"]')).toBeNull();
      expect(top()).toBeLessThan(reserved);
    });

    it('status falha e o catálogo diz Free: a reserva sai, sem botão', async () => {
      const { billing, catalog, update, top, link, reserved } = await renderPending();

      billing.reject(unavailable());
      await update();
      expect(top(), 'só o status falhou').toBe(reserved);

      catalog.resolve({ ...CATALOG, planId: 'free' });
      await update();
      expect(link()).toBeNull();
      expect(top()).toBeLessThan(reserved);
    });
  });

  it.each(THEMES)('logo carregada com borda de 3:1 sobre o painel, no tema %s', async (theme) => {
    await useTheme(theme);
    const { root, update } = await render();
    const toggle = buttonByText(root, 'Conversas');
    if (toggle.offsetWidth > 0) toggle.click();
    await update();

    const panel = query(root, 'aside');
    const logo = query(panel, 'img[src="favicon.svg"]') as HTMLImageElement;
    const tile = await loadRealLogo(logo);
    expect(logo.naturalWidth, 'logo carregada').toBeGreaterThan(0);

    // Elemento gráfico (WCAG 1.4.11): a borda de fora da logo, o contorno se
    // houver ou a própria tile, precisa de 3:1 sobre o fundo do painel.
    const style = getComputedStyle(logo);
    const outlined = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1;
    const edge = outlined ? style.outlineColor : tile;
    const background = getComputedStyle(panel).backgroundColor;
    expect(contrastRatio(edge, background), 'contraste da borda da logo').toBeGreaterThanOrEqual(3);
  });

  it.each(THEMES)('título do cabeçalho legível ao lado do saldo, no tema %s', async (theme) => {
    await useTheme(theme);
    const { root, update } = await render();
    const title = query(root, 'main > header h1');
    expect(title.textContent.trim()).toBe('Novo chat');
    expectReadableTitle(title);

    buttonByText(root, LONG_TITLE).click();
    await update();
    expect(title.textContent.trim()).toBe(LONG_TITLE);
    expectReadableTitle(title);
    // O saldo e o botão continuam inteiros: o título não cresce às custas deles.
    expectInsideViewport({ saldo: query(root, '[data-testid="balance"]') });
    expectNoHorizontalOverflow(containers(root));
  });

  it('cabeçalho de 48 px, com "pontos" à vista e nomes acessíveis', async () => {
    const { root } = await render();
    const mobile = viewport.width < 768;

    expect(query(root, 'main > header').offsetHeight).toBe(48);
    const balance = page.getByRole('group', { name: 'Saldo', exact: true }).element();
    const value = query(balance, 'strong');
    expect(value.textContent).toContain('pontos');
    expectInsideViewport({ 'valor do saldo': value });
    // No celular, "Saldo:" ocupa no máximo o 1 px do sr-only.
    const label = query(balance, 'span').getBoundingClientRect();
    if (mobile) expect(label.width).toBeLessThanOrEqual(1);
    else expect(label.width).toBeGreaterThan(20);

    const toggles = page.getByRole('button', { name: 'Conversas', exact: true }).elements();
    expect(toggles).toHaveLength(mobile ? 1 : 0);
  });

  // No desktop o botão some: a lista de conversas é coluna fixa.
  describe.runIf(viewport.width < 768).each(THEMES)('botão Conversas no tema %s', (theme) => {
    it('tem alvo de toque de 44 px que não cobre os vizinhos', async () => {
      await useTheme(theme);
      const { root } = await render();
      const target = touchTarget(buttonByText(root, 'Conversas'));

      expect.soft(target.width, 'largura do alvo').toBeGreaterThanOrEqual(44);
      expect.soft(target.height, 'altura do alvo').toBeGreaterThanOrEqual(44);
      for (const [name, selector] of [
        ['título', 'main > header h1'],
        ['saldo', '[data-testid="balance"]'],
      ] as const) {
        const neighbor = query(root, selector).getBoundingClientRect();
        expect.soft(target.right, `alvo sobre o ${name}`).toBeLessThanOrEqual(neighbor.left);
      }
      const header = query(root, 'main > header').getBoundingClientRect();
      expect.soft(target.bottom, 'alvo fora do cabeçalho').toBeLessThanOrEqual(header.bottom);
    });
  });
});
