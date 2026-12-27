import { TestBed } from '@angular/core/testing';
import { commands, page } from 'vitest/browser';
import { provideRouter } from '@angular/router';
import type { BillingStatus, CatalogResponse, ImageGeneration, StreamEvent } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import { ChatData, type ChatMessageView } from '../../core/chat/chat-data';
import { ImageEncoder } from '../../core/chat/image-encoder';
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
import { OBJECT_URLS } from './chat-image/chat-image';
import { ChatPage } from './chat-page';

/** Saldo largo: seis dígitos e casa decimal, `123.456,7 pontos`. */
const BALANCE = 123_456_700_000;

const CATALOG: CatalogResponse = {
  planId: 'pro',
  balance: { availableMicropoints: BALANCE, nextExpiration: null },
  freeModels: null,
  imageGeneration: null,
  pause: null,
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

/** Conteúdo do log, que recebe a folga do compositor (`logPadding`). */
function logContent(log: HTMLElement): HTMLElement {
  return required(log.firstElementChild as HTMLElement | null, 'conteúdo do log');
}

/** Envio que o teste conduz (#121): eventos e falha quando o teste quiser. */
function controlledSend() {
  const ctl: {
    emit: (event: StreamEvent) => void;
    fail: (error: Error) => void;
    sendMessage: (
      id: string | null,
      request: unknown,
      onEvent: (event: StreamEvent) => void,
    ) => Promise<void>;
  } = {
    emit: () => undefined,
    fail: () => undefined,
    sendMessage: (
      _id: string | null,
      _request: unknown,
      onEvent: (event: StreamEvent) => void,
    ): Promise<void> =>
      new Promise((_resolve, reject) => {
        ctl.emit = onEvent;
        ctl.fail = reject;
      }),
  };
  return ctl;
}

async function render(
  billing: BillingStatus = BILLING,
  loadBilling: () => Promise<BillingStatus> = () => Promise.resolve(billing),
  loadCatalog: () => Promise<CatalogResponse> = () => Promise.resolve(CATALOG),
  sendMessage: ReturnType<typeof controlledSend>['sendMessage'] = () =>
    new Promise(() => undefined),
) {
  const data = new FakeChatData();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ChatData, useValue: data },
      { provide: ChatApi, useValue: { catalog: loadCatalog, sendMessage } },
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

  it.each(THEMES)(
    'aviso de outro modelo cabe na largura e tem contraste AA, no tema %s (#131)',
    async (theme) => {
      await useTheme(theme);
      const { root, update, data } = await render();
      buttonByText(root, LONG_TITLE).click();
      await update();
      required(data.messages$.get('c1')).next([
        message('u1', 'user', 'Oi'),
        { ...message('a1', 'assistant', 'Olá'), fallback: { requested: 'gpt', served: 'gpt' } },
      ]);
      await update();

      const notice = query(root, '[data-testid="fallback-notice"]');
      expectNoHorizontalOverflow({ aviso: notice });
      expectInsideViewport({ aviso: notice });
      const { color, backgroundColor } = getComputedStyle(notice);
      expect(contrastRatio(color, backgroundColor), 'contraste').toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(THEMES)(
    'o aviso de outro modelo não move o texto da resposta, no tema %s (#131)',
    async (theme) => {
      await useTheme(theme);
      const ctl = controlledSend();
      const { root, update, data } = await render(undefined, undefined, undefined, ctl.sendMessage);
      const draft = query(root, 'textarea') as HTMLTextAreaElement;
      draft.value = 'Oi';
      draft.dispatchEvent(new Event('input'));
      await update();
      buttonByText(root, 'Enviar').click();
      await update();
      ctl.emit({
        type: 'start',
        conversationId: 'c1',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
      });
      ctl.emit({ type: 'delta', text: 'Olá, tudo bem?' });
      await update();
      const top = () =>
        query(root, 'app-markdown-view[data-testid="message-text"]').getBoundingClientRect().top;
      const before = top();

      const fallback = { requested: 'gpt', served: 'claude' } as const;
      ctl.emit({ type: 'done', emptyResponse: false, fallback });
      await update();
      const notice = query(root, '[data-testid="fallback-notice"]');
      expect(notice.getBoundingClientRect().top).toBeGreaterThan(before);
      expect(Math.abs(top() - before), 'salto no done').toBeLessThanOrEqual(1);

      // A mensagem gravada substitui a provisória sem mover o texto.
      required(data.messages$.get('c1')).next([
        message('u1', 'user', 'Oi'),
        { ...message('a1', 'assistant', 'Olá, tudo bem?'), fallback },
      ]);
      await update();
      expect(root.querySelectorAll('[data-testid="fallback-notice"]')).toHaveLength(1);
      expect(Math.abs(top() - before), 'salto na mensagem gravada').toBeLessThanOrEqual(1);
    },
  );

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

  describe.each(THEMES)(
    'compositor limpo no envio e restaurado no erro, tema %s (#121)',
    (theme) => {
      /** Imagem anexada pela colagem, com o encoder simulado (a prévia usa o data URL). */
      const IMAGE = {
        // PNG de 1×1 válido: a prévia carrega como no app.
        dataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        mimeType: 'image/png',
        width: 1,
        height: 1,
        bytes: 70,
      };
      const DRAFT = Array.from({ length: 6 }, (_, i) => `Linha ${String(i + 1)} do rascunho`).join(
        '\n',
      );

      beforeEach(async () => {
        await useTheme(theme);
        TestBed.configureTestingModule({
          providers: [
            { provide: ImageEncoder, useValue: { encode: () => Promise.resolve(IMAGE) } },
          ],
        });
      });

      function pasteImage(root: HTMLElement): void {
        const file = new File(['x'], 'foto.png', { type: 'image/png' });
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: {
            files: [file],
            items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }],
            getData: () => '',
          },
        });
        query(root, 'textarea').dispatchEvent(event);
      }

      function typeDraft(root: HTMLElement, text: string): void {
        const box = query(root, 'textarea') as HTMLTextAreaElement;
        box.value = text;
        box.dispatchEvent(new Event('input'));
      }

      /** Conversa aberta com mensagens, compositor com rascunho de várias linhas e imagem. */
      async function composeAndSend() {
        const ctl = controlledSend();
        const rendered = await render(BILLING, undefined, undefined, ctl.sendMessage);
        const { data, root, update } = rendered;
        buttonByText(root, LONG_TITLE).click();
        await update();
        required(data.messages$.get('c1')).next(LONG_CONVERSATION.slice(0, 4));
        await update();
        const box = query(root, 'textarea') as HTMLTextAreaElement;
        const minHeight = box.offsetHeight;
        pasteImage(root);
        typeDraft(root, DRAFT);
        await update();
        const draftHeight = box.offsetHeight;
        expect(draftHeight, 'rascunho mais alto que o campo vazio').toBeGreaterThan(minHeight);
        // Folga do log com o compositor alto (rascunho e prévia), já medida pelo ResizeObserver.
        const log = query(root, '[role="log"]');
        await expect
          .poll(async () => {
            await update();
            return parseFloat(getComputedStyle(logContent(log)).paddingBottom);
          })
          .toBe(query(root, 'main > form').offsetHeight + 24);
        const tallPadding = parseFloat(getComputedStyle(logContent(log)).paddingBottom);

        buttonByText(root, 'Enviar').click();
        // Antes do próximo quadro: o campo vazio já está na altura mínima.
        expect(box.offsetHeight, 'altura no envio').toBe(minHeight);
        await update();
        return { ...rendered, ctl, box, log, minHeight, draftHeight, tallPadding };
      }

      it('(f) mínimo no envio, a nova bolha à vista acima do compositor', async () => {
        const { root, update, box, minHeight } = await composeAndSend();

        expect(box.value).toBe('');
        expect(box.offsetHeight).toBe(minHeight);
        expect(root.querySelector('[data-testid="attachment-preview"]')).toBeNull();
        // O log segue o encolhimento: a espera fica inteira acima do compositor.
        const composerBox = required(query(root, 'textarea').parentElement);
        const waiting = required(
          Array.from(root.querySelectorAll('[role="log"] article')).find((a) =>
            a.textContent.includes('Gerando e verificando a resposta'),
          ),
        );
        await expect
          .poll(async () => {
            await update();
            return waiting.getBoundingClientRect().bottom;
          })
          .toBeLessThanOrEqual(composerBox.getBoundingClientRect().top);
        expect(document.activeElement).toBe(box);
        expectNoHorizontalOverflow(containers(root));
      });

      it('(f) a última bolha segue visível depois que o compositor encolhe', async () => {
        const { root, update, log, tallPadding } = await composeAndSend();
        const form = query(root, 'main > form');
        const composerBox = required(query(root, 'textarea').parentElement);

        // A folga acompanha o encolhimento (ResizeObserver) e fica menor que antes.
        await expect
          .poll(async () => {
            await update();
            return parseFloat(getComputedStyle(logContent(log)).paddingBottom);
          })
          .toBe(form.offsetHeight + 24);
        expect(parseFloat(getComputedStyle(logContent(log)).paddingBottom)).toBeLessThan(
          tallPadding,
        );

        // Há rolagem de verdade e o log acompanha o fim (following).
        expect(log.scrollHeight, 'log rolável').toBeGreaterThan(log.clientHeight);
        expect(log.scrollTop + log.clientHeight).toBeGreaterThanOrEqual(log.scrollHeight - 1);

        // A última bolha (a espera) fica logo acima do compositor, à vista: nem
        // atrás dele, nem rolada para cima do log.
        const articles = Array.from(log.querySelectorAll('article'));
        const last = required(articles.at(-1));
        expect(last.textContent).toContain('Gerando e verificando a resposta');
        const lastBox = last.getBoundingClientRect();
        const composerTop = composerBox.getBoundingClientRect().top;
        expect(lastBox.bottom, 'atrás do compositor').toBeLessThanOrEqual(composerTop);
        expect(lastBox.bottom, 'longe do compositor').toBeGreaterThanOrEqual(composerTop - 48);
        expect(lastBox.top, 'acima do log').toBeGreaterThanOrEqual(log.getBoundingClientRect().top);
        // A bolha do envio, logo antes da espera, também aparece inteira.
        const sent = required(articles.at(-2));
        expect(sent.textContent).toContain('Linha 6 do rascunho');
        expect(sent.getBoundingClientRect().bottom).toBeLessThanOrEqual(composerTop);
      });

      it('(f, h) restauração volta à altura do texto, com a prévia e tudo na tela', async () => {
        const { root, update, ctl, box, draftHeight } = await composeAndSend();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429));
        await update();

        expect(box.value).toBe(DRAFT);
        expect(box.offsetHeight, 'altura na restauração').toBe(draftHeight);
        expect(document.activeElement).toBe(box);
        expect(box.selectionStart).toBe(DRAFT.length);
        expectNoHorizontalOverflow(containers(root));
        expectInsideViewport({
          ...controls(root),
          'prévia da imagem': query(root, '[data-testid="attachment-preview"]'),
          'botão Remover imagem': query(root, 'button[aria-label="Remover imagem"]'),
          'alerta de erro': query(root, '[data-testid="chat-error"]'),
        });
      });

      it('(h) mensagem que não voltou aparece no alerta sem estourar a largura', async () => {
        const { root, update, ctl } = await composeAndSend();
        typeDraft(root, 'Outra pergunta');
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429));
        await update();

        const unsent = query(root, '[data-testid="unsent-text"]');
        expect(unsent.textContent).toContain('Linha 1 do rascunho');
        expectNoHorizontalOverflow({ ...containers(root), 'mensagem não enviada': unsent });
        expectInsideViewport({
          ...controls(root),
          'alerta de erro': query(root, '[data-testid="chat-error"]'),
          'mensagem não enviada': unsent,
        });
      });
    },
  );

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

/** PNG 1×1 válido: a miniatura da imagem gerada carrega como no app. */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/** Plus: até 2,5 pts por imagem. */
const IMAGE_PAID: ImageGeneration = {
  indicativeMicropoints: 1_500_000,
  worstCaseMicropoints: 2_500_000,
  dailyFree: null,
};
/** Free com as 5 grátis do dia (#151). */
const IMAGE_FREE: ImageGeneration = { ...IMAGE_PAID, dailyFree: { remaining: 5, limit: 5 } };

/** Cor de fundo efetiva: o primeiro ancestral com fundo opaco. */
function backgroundOf(element: Element): string {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color !== 'rgba(0, 0, 0, 0)') return color;
  }
  return getComputedStyle(document.body).backgroundColor;
}

/** Contraste AA do texto (4,5:1) sobre o fundo efetivo. */
function expectAaText(elements: Record<string, Element>): void {
  for (const [name, element] of Object.entries(elements)) {
    const ratio = contrastRatio(getComputedStyle(element).color, backgroundOf(element));
    expect.soft(ratio, `contraste de ${name}`).toBeGreaterThanOrEqual(4.5);
  }
}

/** O placeholder do campo cabe numa linha, sem corte (#151). */
function expectPlaceholderFits(box: HTMLTextAreaElement): void {
  const style = getComputedStyle(box);
  const context = required(document.createElement('canvas').getContext('2d'));
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const available =
    box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  expect
    .soft(context.measureText(box.placeholder).width, `placeholder "${box.placeholder}"`)
    .toBeLessThanOrEqual(available);
}

function expectTouchTarget(name: string, element: HTMLElement): void {
  const box = element.getBoundingClientRect();
  const before = getComputedStyle(element, '::before');
  const target =
    before.content === 'none' || before.position !== 'absolute' ? box : touchTarget(element);
  expect.soft(target.width, `${name}: largura do alvo`).toBeGreaterThanOrEqual(44);
  expect.soft(target.height, `${name}: altura do alvo`).toBeGreaterThanOrEqual(44);
}

describe.each(VIEWPORTS)('gerar imagem em $width px (#126)', (viewport) => {
  beforeEach(async () => {
    localStorage.clear();
    await useViewport(viewport);
  });
  afterEach(async () => {
    localStorage.clear();
    await useTheme('light');
  });

  async function renderImage(
    imageGeneration: ImageGeneration,
    {
      balance = BALANCE,
      generateImage = () => new Promise<void>(() => undefined),
      sendMessage = () => new Promise<void>(() => undefined),
    }: {
      balance?: number;
      generateImage?: (...args: unknown[]) => Promise<void>;
      sendMessage?: (...args: unknown[]) => Promise<void>;
    } = {},
  ) {
    const data = new FakeChatData();
    const bytes = Uint8Array.from(atob(PNG_1X1), (c) => c.charCodeAt(0));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthGateway, useValue: new FakeAuthGateway() },
        { provide: ChatData, useValue: data },
        {
          provide: ChatApi,
          useValue: {
            catalog: () =>
              Promise.resolve({
                ...CATALOG,
                planId: imageGeneration.dailyFree ? 'free' : 'plus',
                imageGeneration,
              }),
            sendMessage,
            generateImage,
            generatedImage: () =>
              Promise.resolve({
                blob: new Blob([bytes], { type: 'image/png' }),
                fileName: 'javi-chat-imagem-20261220-1200.png',
              }),
          },
        },
        { provide: BillingApi, useValue: { status: () => Promise.resolve(BILLING) } },
        {
          provide: OBJECT_URLS,
          useValue: { create: () => `data:image/png;base64,${PNG_1X1}`, revoke: () => undefined },
        },
      ],
    });
    const fixture = TestBed.createComponent(ChatPage);
    const update = () => settle(fixture);
    await update();
    data.balance$.next(balance);
    data.conversations$.next([{ id: 'c1', title: LONG_TITLE, updatedAt: new Date() }]);
    await update();
    return { data, root: fixture.nativeElement as HTMLElement, update };
  }

  function toggle(root: HTMLElement): HTMLButtonElement {
    return query(root, 'button[data-testid="image-mode"]') as HTMLButtonElement;
  }

  describe.each(THEMES)('tema %s', (theme) => {
    beforeEach(async () => {
      await useTheme(theme);
    });

    it('o custo divide a linha com o Enviar nos dois modos, sem uma linha só para os botões', async () => {
      const { root, update } = await renderImage(IMAGE_PAID);
      const sameRow = (label: string, cost: HTMLElement) => {
        const a = cost.getBoundingClientRect();
        const b = buttonByText(root, 'Enviar').getBoundingClientRect();
        expect(a.top < b.bottom && b.top < a.bottom, `${label} na linha do Enviar`).toBe(true);
      };
      sameRow('custo indicativo', query(root, '[data-testid="indicative-cost"]'));

      toggle(root).click();
      await update();

      sameRow('custo da imagem', query(root, '[data-testid="image-cost"]'));
    });

    it('modo texto: o "Parar" entra e sai sem mudar a altura do compositor', async () => {
      let finish: () => void = () => undefined;
      const { root, update } = await renderImage(IMAGE_PAID, {
        sendMessage: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      });
      const composer = query(root, 'main > form');
      const box = query(root, 'textarea') as HTMLTextAreaElement;
      box.value = 'Oi';
      box.dispatchEvent(new Event('input'));
      await update();
      const before = composer.getBoundingClientRect().height;
      const layout = () => {
        expectNoHorizontalOverflow({
          'coluna do chat': query(root, 'main'),
          compositor: composer,
          'ações do compositor': query(root, '[data-testid="composer-actions"]'),
        });
        expectInsideViewport({
          'custo indicativo': query(root, '[data-testid="indicative-cost"]'),
          'botão Enviar': buttonByText(root, 'Enviar'),
        });
      };
      layout();

      buttonByText(root, 'Enviar').click();
      await update();
      const stop = buttonByText(root, 'Parar');
      expect(
        Math.abs(composer.getBoundingClientRect().height - before),
        'salto com o Parar',
      ).toBeLessThanOrEqual(1);
      layout();
      expectInsideViewport({ 'botão Parar': stop });

      finish();
      await update();
      expect(
        Array.from(root.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Parar'),
        'Parar saiu',
      ).toBe(false);
      expect(
        Math.abs(composer.getBoundingClientRect().height - before),
        'salto quando o Parar sai',
      ).toBeLessThanOrEqual(1);
      layout();
    });

    it('ligar o modo troca o modelo pelo chip sem mudar a altura do compositor', async () => {
      const { root, update } = await renderImage(IMAGE_PAID);
      const composer = query(root, 'main > form');
      const before = composer.getBoundingClientRect().height;

      toggle(root).click();
      await update();

      const chip = query(root, '[data-testid="image-chip"]');
      const cost = query(root, '[data-testid="image-cost"]');
      expect(
        Math.abs(composer.getBoundingClientRect().height - before),
        'salto do compositor',
      ).toBeLessThanOrEqual(1);
      expectNoHorizontalOverflow({
        'coluna do chat': query(root, 'main'),
        compositor: composer,
        'ações do compositor': query(root, '[data-testid="composer-actions"]'),
      });
      expectInsideViewport({
        'botão Gerar imagem': toggle(root),
        chip,
        'custo da imagem': cost,
        'botão Enviar': buttonByText(root, 'Enviar'),
      });
      expectTouchTarget('botão Gerar imagem', toggle(root));
      expectTouchTarget('✕ do chip', query(chip, 'button'));
      expectAaText({ chip, 'custo da imagem': cost });
    });

    it('Free com a grátis do dia: rótulo do custo legível e na tela', async () => {
      const { root, update } = await renderImage(IMAGE_FREE, { balance: 0 });
      toggle(root).click();
      await update();

      const cost = query(root, '[data-testid="image-cost"]');
      expectInsideViewport({ 'custo da imagem': cost });
      expectAaText({ 'custo da imagem': cost });
      expectNoHorizontalOverflow({
        'ações do compositor': query(root, '[data-testid="composer-actions"]'),
      });
    });

    it('aviso de saldo curto cabe, com o link de 44 px e texto AA', async () => {
      const { root, update } = await renderImage(IMAGE_PAID, { balance: 1_000_000 });
      toggle(root).click();
      await update();

      const notice = query(root, '[data-testid="image-notice"]');
      const link = query(notice, 'a');
      expectNoHorizontalOverflow({ compositor: query(root, 'main > form'), aviso: notice });
      expectInsideViewport({
        aviso: notice,
        'link de recarga': link,
        'botão Enviar': buttonByText(root, 'Enviar'),
      });
      expectTouchTarget('link de recarga', link);
      expectAaText({ 'texto do aviso': query(notice, 'p'), 'link de recarga': link });
    });

    describe.each(['light', 'dark'] as const)('grátis do dia no tema %s (#151)', (theme) => {
      it.each([
        ['com as 5', { remaining: 5, limit: 5 }, 0],
        ['com 1 restante', { remaining: 1, limit: 5 }, 0],
        ['esgotadas, com saldo', { remaining: 0, limit: 5 }, BALANCE],
        ['plano pago', null, BALANCE],
      ] as const)(
        '%s: contagem legível, na tela e o botão com 44 px',
        async (_s, dailyFree, balance) => {
          await useTheme(theme);
          const { root, update } = await renderImage({ ...IMAGE_PAID, dailyFree }, { balance });
          toggle(root).click();
          await update();

          const cost = query(root, '[data-testid="image-cost"]');
          expectPlaceholderFits(query(root, 'textarea') as HTMLTextAreaElement);
          expectInsideViewport({ 'custo da imagem': cost, 'botão Gerar imagem': toggle(root) });
          expectAaText({ 'custo da imagem': cost });
          expectTouchTarget('botão Gerar imagem', toggle(root));
          expectNoHorizontalOverflow({
            'ações do compositor': query(root, '[data-testid="composer-actions"]'),
          });
        },
      );

      it('esgotadas e sem saldo: o aviso cabe, com o link de 44 px e texto AA', async () => {
        await useTheme(theme);
        const { root, update } = await renderImage(
          { ...IMAGE_PAID, dailyFree: { remaining: 0, limit: 5 } },
          { balance: 1_000_000 },
        );
        toggle(root).click();
        await update();

        const notice = query(root, '[data-testid="image-notice"]');
        const link = query(notice, 'a');
        expectNoHorizontalOverflow({ compositor: query(root, 'main > form'), aviso: notice });
        expectInsideViewport({ aviso: notice, 'link de recarga': link });
        expectTouchTarget('link de recarga', link);
        expectAaText({ 'texto do aviso': query(notice, 'p'), 'link de recarga': link });
      });
    });

    it('espaço da imagem quadrado, do tamanho da miniatura (16rem), na tela e com texto AA', async () => {
      const { root, update } = await renderImage(IMAGE_PAID);
      toggle(root).click();
      await update();
      const box = query(root, 'textarea') as HTMLTextAreaElement;
      box.value = 'Um gato laranja tomando sol';
      box.dispatchEvent(new Event('input'));
      await update();
      buttonByText(root, 'Enviar').click();
      await update();

      const placeholder = query(root, '[data-testid="image-placeholder"]');
      const { width, height } = placeholder.getBoundingClientRect();
      expect(Math.abs(width - height), 'quadrado').toBeLessThanOrEqual(1);
      expect(width, 'até 16rem, como a miniatura').toBeLessThanOrEqual(256);
      expectInsideViewport({ 'espaço da imagem': placeholder });
      expectNoHorizontalOverflow({ mensagens: query(root, '[role="log"]') });
      for (const text of Array.from(placeholder.querySelectorAll('p'))) {
        expectAaText({ [text.textContent.trim()]: text });
      }
    });

    it('a imagem chega sem salto: espaço, legenda e Baixar reservados desde o envio', async () => {
      let emit: (event: StreamEvent) => void = () => undefined;
      let finish: () => void = () => undefined;
      const { root, update, data } = await renderImage(IMAGE_PAID, {
        generateImage: (...args: unknown[]) => {
          emit = args[2] as (event: StreamEvent) => void;
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        },
      });
      buttonByText(root, LONG_TITLE).click();
      await update();
      required(data.messages$.get('c1')).next([]);
      await update();
      toggle(root).click();
      await update();
      const box = query(root, 'textarea') as HTMLTextAreaElement;
      box.value = 'Um gato laranja tomando sol';
      box.dispatchEvent(new Event('input'));
      await update();
      buttonByText(root, 'Enviar').click();
      await update();

      /** Altura ocupada pelas mensagens: do topo da primeira ao fim da última. */
      const span = () => {
        const children = Array.from(logContent(query(root, '[role="log"]')).children);
        const first = required(children.at(0)).getBoundingClientRect();
        const last = required(children.at(-1)).getBoundingClientRect();
        return last.bottom - first.top;
      };
      const generating = span();

      emit({ type: 'start', conversationId: 'c1', userMessageId: 'u9', assistantMessageId: 'a9' });
      await update();
      expect(Math.abs(span() - generating), 'salto no start').toBeLessThanOrEqual(1);

      emit({ type: 'done', emptyResponse: false, image: { attachmentId: 'g9', dailyFree: false } });
      finish();
      await update();
      expect(Math.abs(span() - generating), 'salto no done').toBeLessThanOrEqual(1);

      required(data.messages$.get('c1')).next([
        message('u9', 'user', 'Um gato laranja tomando sol'),
        {
          ...message('a9', 'assistant', ''),
          attachments: [{ id: 'g9', width: 1024, height: 1024, generated: true }],
        },
      ]);
      await update();
      expect(Math.abs(span() - generating), 'salto enquanto a imagem carrega').toBeLessThanOrEqual(
        1,
      );
      await update();
      const image = query(root, '[role="log"] app-chat-image img') as HTMLImageElement;
      await image.decode();
      expect(Math.abs(span() - generating), 'salto com a imagem pronta').toBeLessThanOrEqual(1);
    });

    it('imagem gerada na conversa: "Baixar imagem" de 44 px e visualizador em tela cheia', async () => {
      const { root, update, data } = await renderImage(IMAGE_PAID);
      buttonByText(root, LONG_TITLE).click();
      await update();
      required(data.messages$.get('c1')).next([
        message('u1', 'user', 'Um gato laranja'),
        {
          ...message('a1', 'assistant', ''),
          attachments: [{ id: 'g1', width: 1024, height: 1024, generated: true }],
        },
      ]);
      await update();

      const download = query(root, '[role="log"] button[data-testid="download-image"]');
      expectInsideViewport({ 'Baixar imagem': download });
      // Legenda e botão ficam sob a imagem, não soltos na largura da coluna.
      const thumbnail = query(root, '[role="log"] app-chat-image img').getBoundingClientRect();
      expect(download.getBoundingClientRect().right, 'Baixar longe da imagem').toBeLessThanOrEqual(
        Math.max(thumbnail.right, thumbnail.left + 240) + 0.5,
      );
      expectTouchTarget('Baixar imagem', download);
      expectAaText({ 'Baixar imagem': download });

      query(root, 'button[aria-label="Abrir imagem em tamanho real"]').click();
      await update();
      const dialog = query(root, 'dialog');
      const rect = dialog.getBoundingClientRect();
      expect(Math.round(rect.width)).toBe(window.innerWidth);
      expect(Math.round(rect.height)).toBe(window.innerHeight);
      const close = query(dialog, 'button[aria-label="Fechar imagem"]');
      expectInsideViewport({
        Fechar: close,
        'Baixar no visualizador': query(dialog, 'button[data-testid="download-image"]'),
      });
      expectTouchTarget('Fechar', close);
      expectAaText({ 'legenda Gerada por IA': required(dialog.querySelector('p')) });
    });
  });
});

describe.each(VIEWPORTS)('limite diário atingido em $width px (#132)', (viewport) => {
  beforeEach(async () => {
    localStorage.clear();
    await useViewport(viewport);
  });
  afterEach(async () => {
    localStorage.clear();
    await useTheme('light');
  });

  it('sem pausa, a região live vazia não ocupa altura no compositor', async () => {
    const { root } = await render();
    expect(query(root, '[data-testid="service-pause-region"]').offsetHeight).toBe(0);
  });

  describe.each(THEMES)('tema %s', (theme) => {
    const pause = {
      scope: 'free',
      paidBalance: true,
      resumesAt: new Date(Date.now() + 3_600_000).toISOString(),
    } as const;

    async function sendFromOpenPage() {
      await useTheme(theme);
      const ctl = controlledSend();
      const page = await render(FREE_BILLING, undefined, undefined, ctl.sendMessage);
      buttonByText(page.root, LONG_TITLE).click();
      await page.update();
      const box = query(page.root, 'textarea') as HTMLTextAreaElement;
      box.value = 'Oi';
      box.dispatchEvent(new Event('input'));
      await page.update();
      buttonByText(page.root, 'Enviar').click();
      await page.update();
      return { ...page, ctl };
    }

    it('aviso do envio recusado: contraste AA, na largura, e a região vazia não ocupa lugar', async () => {
      const { root, update, ctl } = await sendFromOpenPage();
      const region = query(root, '[data-testid="chat-notice-region"]');
      const above = required(region.previousElementSibling);
      expect(region.offsetHeight).toBe(0);
      expect(
        region.getBoundingClientRect().bottom - above.getBoundingClientRect().bottom,
        'espaço da região vazia',
      ).toBeLessThanOrEqual(0.5);

      ctl.fail(
        new ApiRequestError('SERVICE_PAUSED', 'x', 429, { ...pause, retryAfterSeconds: 60 }),
      );
      await update();
      const notice = query(root, '[data-testid="chat-notice"]');
      expect(notice.textContent).toContain('voltou para o campo');
      expectAaText({ aviso: notice });
      expectNoHorizontalOverflow({ aviso: notice });
      expectInsideViewport({ aviso: notice });
    });

    it('aviso de resposta cobrada do saldo pago: contraste AA, na largura, sem mover o texto', async () => {
      const { data, root, update, ctl } = await sendFromOpenPage();
      ctl.emit({
        type: 'start',
        conversationId: 'c1',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        pause,
      });
      await update();
      // A faixa entra no `start`, antes do texto; a folga do log segue a altura
      // do compositor pelo ResizeObserver, que é assíncrono.
      const log = query(root, '[role="log"]');
      await expect
        .poll(async () => {
          await update();
          return parseFloat(getComputedStyle(logContent(log)).paddingBottom);
        })
        .toBeGreaterThanOrEqual(query(root, 'main > form').offsetHeight);
      ctl.emit({ type: 'delta', text: 'Olá, tudo bem?' });
      await update();
      // Posição dentro do conteúdo: na tela baixa, quem acompanha o fim rola até
      // o aviso, e essa rolagem não é salto de layout.
      const top = () =>
        query(root, 'app-markdown-view[data-testid="message-text"]').getBoundingClientRect().top +
        log.scrollTop;
      const toEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight;
      const before = top();
      ctl.emit({ type: 'done', emptyResponse: false });
      await update();
      const notice = () => query(root, '[data-testid="paid-notice"]');
      expect(notice().getBoundingClientRect().top + log.scrollTop).toBeGreaterThan(before);
      expect(toEnd(), 'fim da conversa à vista no done').toBeLessThanOrEqual(1);
      expect(Math.abs(top() - before), 'salto no done').toBeLessThanOrEqual(1);
      expectAaText({ aviso: notice() });
      expectNoHorizontalOverflow({ aviso: notice() });
      expectInsideViewport({ aviso: notice() });

      required(data.messages$.get('c1')).next([
        message('u1', 'user', 'Oi'),
        message('a1', 'assistant', 'Olá, tudo bem?'),
      ]);
      await update();
      expect(root.querySelectorAll('[data-testid="paid-notice"]')).toHaveLength(1);
      expect(Math.abs(top() - before), 'salto na mensagem gravada').toBeLessThanOrEqual(1);
    });

    it.each(['free', 'all'] as const)(
      'faixa %s inteira no compositor, legível, sem cobrir a conversa',
      async (scope) => {
        await useTheme(theme);
        const pause = { scope, resumesAt: new Date(Date.now() + 3_600_000).toISOString() };
        const { data, root, update } = await render(BILLING, undefined, () =>
          Promise.resolve({ ...CATALOG, pause }),
        );
        buttonByText(root, LONG_TITLE).click();
        await update();
        required(data.messages$.get('c1')).next(LONG_CONVERSATION);
        const box = query(root, 'textarea') as HTMLTextAreaElement;
        box.value = 'Uma pergunta que fica esperando a volta do serviço.';
        box.dispatchEvent(new Event('input'));
        await update();

        const banner = query(root, '[data-testid="service-pause"]');
        expectNoHorizontalOverflow({ ...containers(root), faixa: banner });
        expectInsideViewport({ ...controls(root), faixa: banner });
        expectAaText({ faixa: banner });

        const log = query(root, '[role="log"]');
        const composer = query(root, 'main > form').getBoundingClientRect();
        expect(composer.top, 'compositor abaixo do cabeçalho').toBeGreaterThan(
          query(root, 'main > header').getBoundingClientRect().bottom,
        );
        expect(composer.bottom, 'compositor na tela').toBeLessThanOrEqual(window.innerHeight + 0.5);
        const last = required(logContent(log).lastElementChild);
        // A folga do log segue a altura medida pelo ResizeObserver, que é assíncrona.
        await expect
          .poll(async () => {
            await update();
            return last.getBoundingClientRect().bottom;
          })
          .toBeLessThanOrEqual(composer.top + 0.5);
      },
    );
  });
});
