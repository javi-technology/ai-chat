import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  BillingStatus,
  CatalogResponse,
  GenerateImageRequest,
  ImageGeneration,
  SendMessageRequest,
  StreamEvent,
} from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { APP_VERSION } from '../../core/app-version';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import {
  ChatData,
  type ChatMessageView,
  type ConversationSummary,
} from '../../core/chat/chat-data';
import { ImageEncoder, type EncodedImage } from '../../core/chat/image-encoder';
import { buttonByText, query, required } from '../../../testing/dom';
import { FakeAuthGateway, settle } from '../../../testing/fake-auth-gateway';
import { FakeChatData } from '../../../testing/fake-chat-data';
import { OBJECT_URLS } from './chat-image/chat-image';
import { ChatPage } from './chat-page';

const CATALOG: CatalogResponse = {
  planId: 'free',
  balance: { availableMicropoints: 0, nextExpiration: null },
  freeModels: null,
  imageGeneration: null,
  pause: null,
  models: [
    {
      id: 'm1',
      brand: 'claude',
      indicativeMicropoints: 350_000,
      contextTokens: 100,
      acceptsImages: true,
    },
    {
      id: 'm0',
      brand: 'gpt',
      indicativeMicropoints: 100_000,
      contextTokens: 8000,
      acceptsImages: false,
    },
    {
      id: 'g1',
      brand: 'gemini',
      indicativeMicropoints: 20_000_000,
      contextTokens: 8000,
      acceptsImages: true,
    },
  ],
};

/** Dia de hoje em São Paulo (`AAAA-MM-DD`), como as Functions marcam a cota. */
function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

type SendFn = (
  conversationId: string | null,
  request: SendMessageRequest,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
) => Promise<void>;

type GenerateFn = (
  conversationId: string | null,
  request: GenerateImageRequest,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
) => Promise<void>;

function fakeApi() {
  return {
    catalog: vi.fn(() => Promise.resolve(CATALOG)),
    renameConversation: vi.fn(() => Promise.resolve()),
    deleteConversation: vi.fn(() => Promise.resolve()),
    sendMessage: vi.fn<SendFn>(() => Promise.resolve()),
    generateImage: vi.fn<GenerateFn>(() => Promise.resolve()),
    generatedImage: vi.fn(() =>
      Promise.resolve({ blob: new Blob([], { type: 'image/png' }), fileName: 'imagem.png' }),
    ),
  };
}

/** Status da cobrança (#10) com a cobrança desligada e o plano Free. */
function billingStatus(overrides: Partial<BillingStatus> = {}): BillingStatus {
  return {
    enabled: false,
    planId: 'free',
    planSource: 'free',
    plans: [],
    subscription: null,
    ...overrides,
  };
}

async function render(
  setup: (api: ReturnType<typeof fakeApi>) => void = () => undefined,
  billing: () => Promise<BillingStatus> = () => Promise.resolve(billingStatus()),
) {
  const data = new FakeChatData();
  const api = fakeApi();
  setup(api);
  const billingApi = { status: vi.fn(billing) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ChatData, useValue: data },
      { provide: ChatApi, useValue: api },
      { provide: BillingApi, useValue: billingApi },
      { provide: OBJECT_URLS, useValue: { create: () => 'blob:gerada', revoke: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(ChatPage);
  await settle(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { data, api, billingApi, fixture, root, update: () => settle(fixture) };
}

function typeDraft(root: HTMLElement, text: string): void {
  const box = query(root, 'textarea') as HTMLTextAreaElement;
  box.value = text;
  box.dispatchEvent(new Event('input'));
}

/** Regiões que anunciam o elemento: ele e os ancestrais com `aria-live` ou papel vivo. */
function liveRegionsOf(element: Element): Element[] {
  const regions: Element[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const role = node.getAttribute('role');
    if (node.hasAttribute('aria-live') || role === 'alert' || role === 'status' || role === 'log') {
      regions.push(node);
    }
  }
  return regions;
}

function sendButton(root: HTMLElement): HTMLButtonElement {
  return buttonByText(root, 'Enviar');
}

/** Tecla no campo da mensagem; devolve se o padrão (quebra de linha) foi evitado. */
function pressKey(root: HTMLElement, init: KeyboardEventInit): boolean {
  const box = query(root, 'textarea');
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  box.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('ChatPage', () => {
  describe('marca e plano no painel (#113)', () => {
    /** Link do plano no topo do painel de conversas, se houver. */
    function planLink(root: HTMLElement): HTMLAnchorElement | null {
      return query(root, 'aside').querySelector<HTMLAnchorElement>('[data-testid="plan-link"]');
    }

    it('mostra a logo decorativa ao lado de javi-chat, sem novo título', async () => {
      const { root } = await render();
      const aside = query(root, 'aside');
      const name = query(aside, '[data-testid="app-name"]');
      expect(name.textContent.trim()).toBe('javi-chat');

      const logo = query(aside, 'img[src="favicon.svg"]');
      expect(logo.getAttribute('alt')).toBe('');
      expect(logo.getAttribute('aria-hidden')).toBe('true');
      // Logo e nome lado a lado, no mesmo grupo da marca.
      expect(logo.parentElement).toBe(name.parentElement);
      expect(aside.querySelector('h1')).toBeNull();
    });

    it('no Free com a cobrança ligada, leva a /planos para assinar', async () => {
      const { root } = await render(undefined, () =>
        Promise.resolve(billingStatus({ enabled: true })),
      );
      const link = required(planLink(root), 'link do plano');
      expect(link.textContent.replace(/\s+/g, ' ').trim()).toBe('Ver planos');
      // Sem chevron: o destaque do Free vem da cor, não de parecer o plano.
      expect(link.querySelector('svg')).toBeNull();
      expect(link.getAttribute('href')).toBe('/planos?de=chat');
    });

    it('no Free com a cobrança desligada, não mostra o botão', async () => {
      const { root } = await render();
      expect(planLink(root)).toBeNull();
    });

    it.each([
      ['plus', 'Plano Plus'],
      ['pro', 'Plano Pro'],
    ] as const)('assinante %s vê o nome do plano e vai ao gerenciamento', async (planId, label) => {
      const { root } = await render(undefined, () =>
        Promise.resolve(billingStatus({ enabled: true, planId, planSource: 'stripe' })),
      );
      const link = required(planLink(root), 'link do plano');
      expect(query(link, '[data-testid="plan-label"]').textContent.trim()).toBe(label);
      expect(link.textContent.replace(/\s+/g, ' ').trim()).toBe(`${label}, gerenciar assinatura`);
      expect(link.getAttribute('href')).toBe('/planos?de=chat');
      // Chevron decorativo: o nome do plano parece clicável, sem entrar no nome acessível.
      expect(query(link, 'svg').getAttribute('aria-hidden')).toBe('true');
    });

    it('plano pago por concessão aparece mesmo com a cobrança desligada', async () => {
      const { root } = await render(undefined, () =>
        Promise.resolve(billingStatus({ planId: 'plus', planSource: 'manual' })),
      );
      expect(query(required(planLink(root)), '[data-testid="plan-label"]').textContent.trim()).toBe(
        'Plano Plus',
      );
    });

    it('sem o status da cobrança, usa o plano do catálogo', async () => {
      const { root } = await render(
        (api) => api.catalog.mockResolvedValue({ ...CATALOG, planId: 'pro' }),
        () => Promise.reject(new Error('offline')),
      );
      expect(query(required(planLink(root)), '[data-testid="plan-label"]').textContent.trim()).toBe(
        'Plano Pro',
      );
    });

    it('sem o status da cobrança e no Free, esconde o botão', async () => {
      const { root } = await render(undefined, () => Promise.reject(new Error('offline')));
      expect(planLink(root)).toBeNull();
    });

    it('consulta o status da cobrança uma vez só', async () => {
      const { billingApi } = await render();
      expect(billingApi.status).toHaveBeenCalledTimes(1);
    });

    describe('sem salto enquanto a cobrança carrega', () => {
      beforeEach(() => {
        localStorage.clear();
      });
      afterEach(() => {
        localStorage.clear();
      });

      /** Status que só responde quando o teste manda. */
      function deferredBilling() {
        let resolve: (status: BillingStatus) => void = () => undefined;
        const promise = new Promise<BillingStatus>((r) => (resolve = r));
        return { load: () => promise, resolve };
      }

      function placeholder(root: HTMLElement): HTMLElement | null {
        return query(root, 'aside').querySelector<HTMLElement>(
          '[data-testid="plan-link-placeholder"]',
        );
      }

      it('reserva a altura do botão, sem nada interativo, até o status chegar', async () => {
        const billing = deferredBilling();
        const { root, update } = await render(undefined, billing.load);

        const reserved = required(placeholder(root), 'reserva do botão');
        expect(reserved.getAttribute('aria-hidden')).toBe('true');
        expect(reserved.classList).toContain('min-h-11');
        expect(reserved.querySelector('a, button, [tabindex]')).toBeNull();
        expect(reserved.textContent.trim()).toBe('');
        expect(planLink(root)).toBeNull();

        billing.resolve(billingStatus({ enabled: true }));
        await update();
        expect(placeholder(root)).toBeNull();
        expect(planLink(root)).not.toBeNull();
      });

      it('sem botão (Free com a cobrança desligada), a reserva some e não volta', async () => {
        const first = deferredBilling();
        const { root, update } = await render(undefined, first.load);
        first.resolve(billingStatus());
        await update();
        expect(placeholder(root)).toBeNull();
        expect(planLink(root)).toBeNull();

        // Na próxima visita neste aparelho, nada é reservado: o painel já nasce certo.
        TestBed.resetTestingModule();
        const second = deferredBilling();
        const next = await render(undefined, second.load);
        expect(placeholder(next.root)).toBeNull();
      });

      it('com o botão na última visita, reserva de novo na próxima', async () => {
        const { update } = await render(undefined, () =>
          Promise.resolve(billingStatus({ enabled: true })),
        );
        await update();

        TestBed.resetTestingModule();
        const { root } = await render(undefined, deferredBilling().load);
        expect(placeholder(root)).not.toBeNull();
      });

      it('se o status falha, a reserva sai e vale o plano do catálogo', async () => {
        const { root } = await render(undefined, () => Promise.reject(new Error('offline')));
        expect(placeholder(root)).toBeNull();
        expect(planLink(root)).toBeNull();
      });
    });

    it('fica abaixo de javi-chat e acima de Novo chat, com alvo de 44 px', async () => {
      const { root } = await render(undefined, () =>
        Promise.resolve(billingStatus({ enabled: true })),
      );
      const aside = query(root, 'aside');
      const link = required(planLink(root));
      const name = query(aside, '[data-testid="app-name"]');
      const newChat = buttonByText(aside, 'Novo chat');
      expect(name.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.compareDocumentPosition(newChat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // O jsdom não mede: as classes fixam o alvo, e o layout.spec mede no Chromium.
      expect(link.classList).toContain('min-h-11');
      expect(link.className).toMatch(/focus-visible:outline/);
    });
  });

  describe('versão (#66)', () => {
    it('mostra a versão publicada no rodapé do painel de conversas', async () => {
      TestBed.configureTestingModule({ providers: [{ provide: APP_VERSION, useValue: '1.2.3' }] });
      const { root } = await render();
      const footer = query(root, '[data-testid="app-version"]');
      expect(footer.textContent.trim()).toBe('v1.2.3');
      expect(footer.closest('aside')).not.toBeNull();
    });

    it('no celular o rodapé vem depois da lista, sem a lista por cima', async () => {
      const { root } = await render();
      // O jsdom não mede layout: o teste fixa a estrutura, e a captura em
      // 360x740 no Chromium confere o resultado.
      const footer = query(root, '[data-testid="app-version"]');
      const nav = query(root, 'nav[aria-label="Conversas"]');
      // No celular a lista não encolhe e quem rola é o painel: encolhida
      // (min-h-0 sem rolagem própria), os itens transbordavam por cima do
      // rodapé. Mesma classe do PR #69.
      expect(nav.classList).toContain('shrink-0');
      expect(nav.classList).not.toContain('min-h-0');
      expect(nav.classList).not.toContain('overflow-y-auto');
      // Na coluna lateral a lista ocupa a sobra e rola sozinha.
      expect(nav.classList).toContain('md:min-h-0');
      expect(nav.classList).toContain('md:flex-1');
      expect(nav.classList).toContain('md:overflow-y-auto');
      // O rodapé vem logo depois da lista, fora dela.
      expect(footer.classList).toContain('shrink-0');
      expect(nav.nextElementSibling).toBe(footer);
    });

    it('fora do CI mostra dev', async () => {
      const { root } = await render();
      expect(query(root, '[data-testid="app-version"]').textContent.trim()).toBe('dev');
    });
  });

  describe('saldo e modelos', () => {
    it('avisa quando o assinante está usando a cota diária do Free', async () => {
      const { data, root, update } = await render();
      const notice = () => root.querySelector('[data-testid="free-quota"]');

      data.freeQuotaDay$.next(todayInSaoPaulo());
      await update();
      expect(notice()?.textContent).toContain(
        'Seu saldo do plano acabou. Você está usando a cota diária do Free',
      );
      // Anunciada uma vez só, pela região viva do log.
      expect(liveRegionsOf(required(notice()))).toEqual([query(root, '[aria-label="Mensagens"]')]);

      // Marca de outro dia é cota vencida: sem aviso.
      data.freeQuotaDay$.next('2000-01-01');
      await update();
      expect(notice()).toBeNull();

      data.freeQuotaDay$.next(null);
      await update();
      expect(notice()).toBeNull();
    });

    it('avisa da cota diária pelo catálogo, antes de a carteira marcar o dia (#92)', async () => {
      const { root } = await render((api) => {
        api.catalog.mockResolvedValue({ ...CATALOG, planId: 'plus', freeModels: 'free_quota' });
      });

      const notice = query(root, '[data-testid="free-quota"]');
      expect(notice.textContent.replace(/\s+/g, ' ').trim()).toBe(
        'Seu saldo do plano acabou. Você está usando a cota diária do Free, que só paga modelos do Free e renova todo dia.',
      );
      expect(liveRegionsOf(notice)).toEqual([query(root, '[aria-label="Mensagens"]')]);
    });

    it('com o saldo do plano, nenhum aviso de troca de modelos (#102)', async () => {
      const { root } = await render((api) => {
        api.catalog.mockResolvedValue({ ...CATALOG, planId: 'pro' });
      });

      expect(root.querySelector('[data-testid="free-quota"]')).toBeNull();
      expect(query(root, '[aria-label="Mensagens"]').textContent).not.toContain('Free');
    });

    it('mostra o saldo em pontos e "sem dado" quando a carteira não existe', async () => {
      const { data, root, update } = await render();

      data.balance$.next(12_500_000);
      await update();
      expect(query(root, '[data-testid="balance"]').textContent).toContain('12,5 pontos');

      // Um ponto exato fica no singular (#151).
      data.balance$.next(1_000_000);
      await update();
      expect(query(root, '[data-testid="balance"]').textContent).toContain('1 ponto');
      expect(query(root, '[data-testid="balance"]').textContent).not.toContain('1 pontos');

      data.balance$.next(null);
      await update();
      const balance = query(root, '[data-testid="balance"]').textContent;
      expect(balance).toContain('sem dado');
      expect(balance).not.toMatch(/\b0 pontos/);
    });

    it('próxima expiração num detalhe acessível por teclado e leitor de tela (#91)', async () => {
      const { data, root, update } = await render();
      data.balance$.next(5_000_000_000);
      data.nextExpiration$.next({
        micropoints: 1_000_000_000,
        expiresAt: new Date('2027-03-05T15:00:00Z'),
      });
      await update();

      // A pílula continua compacta: o detalhe fica atrás de um botão.
      const toggle = query(root, '[data-testid="balance-expiration-toggle"]') as HTMLButtonElement;
      expect(toggle.tagName).toBe('BUTTON');
      expect(toggle.type).toBe('button');
      expect(toggle.getAttribute('aria-label')).toBe('Próxima expiração do saldo');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(root.querySelector('[data-testid="balance-expiration"]')).toBeNull();

      toggle.click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const detail = query(root, '[data-testid="balance-expiration"]');
      expect(toggle.getAttribute('aria-controls')).toBe(detail.id);
      expect(detail.textContent.replace(/\s+/g, ' ').trim()).toBe(
        '1.000 pontos vencem em 05/03/2027.',
      );

      // Esc (com o foco no botão, onde o clique o deixa) fecha o detalhe.
      toggle.focus();
      toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await update();
      expect(root.querySelector('[data-testid="balance-expiration"]')).toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(toggle);
    });

    it('botão da expiração: foco visível e área de toque de 44 px sem alargar a pílula (#91)', async () => {
      const { data, root, update } = await render();
      data.nextExpiration$.next({
        micropoints: 1_000_000_000,
        expiresAt: new Date('2027-03-05T15:00:00Z'),
      });
      await update();

      const classes = query(root, '[data-testid="balance-expiration-toggle"]').classList;
      for (const name of [
        'focus-visible:outline-2',
        'focus-visible:outline-offset-2',
        'focus-visible:outline-focus',
        // 24 px visíveis + 2 × 10 px do ::before = 44 px de área de toque.
        'size-6',
        'relative',
        'before:absolute',
        'before:-inset-2.5',
        "before:content-['']",
      ]) {
        expect(classes.contains(name), name).toBe(true);
      }
    });

    it('detalhe aberto fecha com Esc de qualquer ponto e com clique fora (#91)', async () => {
      const { data, root, update } = await render();
      data.nextExpiration$.next({
        micropoints: 1_000_000_000,
        expiresAt: new Date('2027-03-05T15:00:00Z'),
      });
      await update();
      const toggle = query(root, '[data-testid="balance-expiration-toggle"]') as HTMLButtonElement;
      const detail = () => root.querySelector('[data-testid="balance-expiration"]');

      // Esc com o foco fora do botão (ex.: no campo de mensagem).
      toggle.click();
      await update();
      const draft = query(root, 'textarea') as HTMLTextAreaElement;
      draft.focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await update();
      expect(detail()).toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      // Quem estava digitando não perde o foco.
      expect(document.activeElement).toBe(draft);

      // Clique dentro do detalhe não fecha; clique fora fecha.
      toggle.click();
      await update();
      required(detail()).dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await update();
      expect(detail()).not.toBeNull();
      query(root, 'h1').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await update();
      expect(detail()).toBeNull();
    });

    it('sem pacote mensal vigente, a pílula não tem detalhe de expiração (#91)', async () => {
      const { data, root, update } = await render();
      data.balance$.next(30_000_000);
      data.nextExpiration$.next(null);
      await update();

      expect(root.querySelector('[data-testid="balance-expiration-toggle"]')).toBeNull();
    });

    it('falha ao ler o saldo aparece como indisponível, não como zero', async () => {
      const { data, root, update } = await render();
      data.balance$.error(new Error('offline'));
      await update();
      expect(query(root, '[data-testid="balance"]').textContent).toContain('indisponível');
    });

    it('lista os modelos por marca com ícone e custo indicativo, sem nome técnico (#102)', async () => {
      const { root, update } = await render();

      const combobox = query(root, '[role="combobox"]');
      expect(root.querySelector('select')).toBeNull();
      expect(combobox.textContent).toContain('Claude');
      combobox.click();
      await update();
      const groups = Array.from(root.querySelectorAll('[role="listbox"] > [role="group"]'));
      expect(
        groups.map((g) => g.querySelector('svg[data-brand]')?.getAttribute('data-brand')),
      ).toEqual(['claude', 'gpt', 'gemini']);
      expect(query(root, '[data-testid="indicative-cost"]').textContent).toContain(
        '~0,35 pontos por mensagem',
      );
    });

    it('repassa ao seletor o aviso de cota diária do Free (#92)', async () => {
      const { root } = await render((api) => {
        api.catalog.mockResolvedValue({ ...CATALOG, planId: 'plus', freeModels: 'free_quota' });
      });

      const combobox = query(root, '[role="combobox"]');
      const note = root.querySelector(`#${combobox.getAttribute('aria-describedby') ?? 'x'}`);
      expect(note?.textContent).toContain('cota diária do Free');
    });

    it('403 MODEL_NOT_IN_PLAN recarrega o catálogo e escolhe a primeira marca do novo conjunto (#92)', async () => {
      const { api, root, update } = await render();
      const free: CatalogResponse = {
        ...CATALOG,
        planId: 'plus',
        freeModels: 'free_quota',
        models: [
          {
            id: 'f-claude',
            brand: 'claude',
            indicativeMicropoints: 1,
            contextTokens: 8000,
            acceptsImages: true,
          },
        ],
      };
      api.catalog.mockResolvedValueOnce(free);
      api.sendMessage.mockRejectedValue(
        new ApiRequestError(
          'MODEL_NOT_IN_PLAN',
          'Este modelo não está disponível no seu plano.',
          403,
        ),
      );

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      await update();

      expect(api.catalog).toHaveBeenCalledTimes(2);
      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Os modelos disponíveis mudaram com o seu saldo. Escolha um e envie de novo.',
      );
      typeDraft(root, 'Oi de novo');
      await update();
      sendButton(root).click();
      await update();
      expect(required(api.sendMessage.mock.calls[1])[1].modelId).toBe('f-claude');
    });

    it('403 MODEL_NOT_IN_PLAN mantém a marca escolhida se ela existe no novo conjunto (#92)', async () => {
      const { api, root, update } = await render();
      const model = (id: string, brand: 'claude' | 'gpt') => ({
        id,
        brand,
        indicativeMicropoints: 1,
        contextTokens: 8000,
        acceptsImages: true,
      });
      api.catalog.mockResolvedValueOnce({
        ...CATALOG,
        planId: 'plus',
        freeModels: 'free_quota',
        models: [model('f-claude', 'claude'), model('f-gpt', 'gpt')],
      });
      api.sendMessage.mockRejectedValueOnce(
        new ApiRequestError(
          'MODEL_NOT_IN_PLAN',
          'Este modelo não está disponível no seu plano.',
          403,
        ),
      );
      query(root, '[role="combobox"]').click();
      await update();
      required(
        Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
          o.textContent.includes('GPT'),
        ),
      ).click();
      await update();

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      await update();
      typeDraft(root, 'Oi de novo');
      await update();
      sendButton(root).click();
      await update();

      expect(required(api.sendMessage.mock.calls[1])[1].modelId).toBe('f-gpt');
    });

    it('catálogo novo sem modelos limpa a escolha (#92)', async () => {
      const { api, fixture, root, update } = await render();
      api.catalog.mockResolvedValueOnce({
        ...CATALOG,
        planId: 'plus',
        freeModels: 'free_quota',
        models: [],
      });
      api.sendMessage.mockRejectedValueOnce(
        new ApiRequestError(
          'MODEL_NOT_IN_PLAN',
          'Este modelo não está disponível no seu plano.',
          403,
        ),
      );

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      await update();

      const page = fixture.componentInstance as unknown as { modelId: { value: string } };
      expect(page.modelId.value).toBe('');
    });

    it('trocar o modelo no seletor muda o custo indicativo e o modelo do envio', async () => {
      const { api, root, update } = await render();

      query(root, '[role="combobox"]').click();
      await update();
      required(
        Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
          o.textContent.includes('GPT'),
        ),
      ).click();
      await update();
      expect(query(root, '[data-testid="indicative-cost"]').textContent).toContain(
        '~0,1 pontos por mensagem',
      );

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      expect(required(api.sendMessage.mock.calls[0])[1].modelId).toBe('m0');
    });

    it('Escape no seletor aberto fecha só a lista, não o painel de conversas', async () => {
      const { root, update } = await render();
      const combobox = query(root, '[role="combobox"]');
      combobox.click();
      await update();
      // Abrir o seletor fecha o painel; aqui ele é reaberto com a lista ainda
      // aberta (o clique do jsdom não dispara o pointerdown que a fecharia).
      buttonByText(root, 'Conversas').click();
      await update();
      expect(root.querySelector('[role="listbox"]')).not.toBeNull();

      combobox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await update();

      expect(root.querySelector('[role="listbox"]')).toBeNull();
      expect(buttonByText(root, 'Conversas').getAttribute('aria-expanded')).toBe('true');
    });
  });

  describe('envio', () => {
    it('num chat novo, envia sem conversa, abre a que o servidor criou e mostra o streaming', async () => {
      const { api, data, root, update } = await render();
      let emit!: (event: StreamEvent) => void;
      let finish!: () => void;
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        emit = onEvent;
        return new Promise((resolve) => {
          finish = resolve;
        });
      });

      typeDraft(root, 'Como faço um bolo?');
      await update();
      sendButton(root).click();
      await update();

      const [conversationId, request] = required(api.sendMessage.mock.calls[0]);
      expect(conversationId).toBeNull();
      expect(request).toMatchObject({ modelId: 'm1', content: 'Como faço um bolo?' });
      expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(sendButton(root).disabled).toBe(true);

      emit({
        type: 'start',
        conversationId: 'new',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
      });
      await update();
      expect(data.messages).toHaveBeenCalledWith('new');
      emit({ type: 'delta', text: 'Misture ' });
      emit({ type: 'delta', text: 'tudo.' });
      await update();
      expect(root.textContent).toContain('Misture tudo.');
      expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe('');

      emit({ type: 'done', emptyResponse: false });
      finish();
      await update();
      expect(buttonByText(root, 'Enviar')).toBeTruthy();

      typeDraft(root, 'De novo');
      await update();
      sendButton(root).click();
      await update();
      const [secondConversation, second] = required(api.sendMessage.mock.calls[1]);
      expect(secondConversation).toBe('new');
      expect(second.requestId).not.toBe(request.requestId);
    });

    it('erro antes do stream mostra a mensagem, preserva o texto e libera o botão', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429),
      );

      typeDraft(root, 'Minha pergunta');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Muitas tentativas em pouco tempo.',
      );
      expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe('Minha pergunta');
      expect(sendButton(root).disabled).toBe(false);
    });

    it('envio recusado num chat novo continua sem conversa aberta', async () => {
      const { api, data, root, update } = await render();
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402),
      );

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      api.sendMessage.mockResolvedValue(undefined);
      sendButton(root).click();
      await update();

      expect(data.messages).not.toHaveBeenCalled();
      expect(required(api.sendMessage.mock.calls[1])[0]).toBeNull();
    });

    it('saldo insuficiente sugere os modelos que cabem', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402, {
          alternativeModels: ['m0'],
        }),
      );

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Escolha um modelo mais barato: GPT.',
      );
    });

    it('saldo insuficiente distingue pelo custo os modelos da mesma marca (#102)', async () => {
      const { api, root, update } = await render((fake) => {
        const base = { contextTokens: 8000, acceptsImages: true };
        fake.catalog.mockResolvedValue({
          ...CATALOG,
          planId: 'plus',
          models: [
            { ...base, id: 'claude-haiku', brand: 'claude', indicativeMicropoints: 1_000_000 },
            { ...base, id: 'gpt-mini', brand: 'gpt', indicativeMicropoints: 3_430_000 },
            { ...base, id: 'gpt-nano', brand: 'gpt', indicativeMicropoints: 860_000 },
          ],
        });
      });
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402, {
          alternativeModels: ['gpt-nano', 'claude-haiku'],
        }),
      );

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Escolha um modelo mais barato: GPT (~0,86 pontos), Claude.',
      );
    });

    it('custos que só coincidem no arredondamento saem diferentes no 402 e ao lado do seletor (#102)', async () => {
      const { api, root, update } = await render((fake) => {
        const base = { contextTokens: 8000, acceptsImages: true, brand: 'claude' as const };
        fake.catalog.mockResolvedValue({
          ...CATALOG,
          planId: 'plus',
          models: [
            { ...base, id: 'a', indicativeMicropoints: 9_999_000 },
            { ...base, id: 'b', indicativeMicropoints: 9_996_000 },
          ],
        });
      });
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402, {
          alternativeModels: ['b', 'a'],
        }),
      );
      expect(query(root, '[data-testid="indicative-cost"]').textContent).toContain('~9,999 pontos');

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Claude (~9,996 pontos), Claude (~9,999 pontos).',
      );
    });

    it('com o mesmo custo exato, o 402 e o texto ao lado do seletor dizem qual é a mais avançada (#102)', async () => {
      const { api, root, update } = await render((fake) => {
        const base = { contextTokens: 8000, acceptsImages: true, brand: 'claude' as const };
        fake.catalog.mockResolvedValue({
          ...CATALOG,
          planId: 'plus',
          models: [
            { ...base, id: 'a', indicativeMicropoints: 10_000_000 },
            { ...base, id: 'b', indicativeMicropoints: 10_000_000 },
          ],
        });
      });
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402, {
          alternativeModels: ['b', 'a'],
        }),
      );
      const cost = query(root, '[data-testid="indicative-cost"]').textContent;
      expect(cost.replace(/\s+/g, ' ').trim()).toBe('~10 pontos por mensagem, mais avançada');

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Claude (~10 pontos), Claude (~10 pontos, mais avançada).',
      );
    });

    it('com três custos exatos iguais, o 402 diz qual é a mais avançada e qual é a intermediária (#102)', async () => {
      const { api, root, update } = await render((fake) => {
        const base = { contextTokens: 8000, acceptsImages: true, brand: 'claude' as const };
        fake.catalog.mockResolvedValue({
          ...CATALOG,
          planId: 'pro',
          models: [
            { ...base, id: 'a', indicativeMicropoints: 10_000_000 },
            { ...base, id: 'b', indicativeMicropoints: 10_000_000 },
            { ...base, id: 'c', indicativeMicropoints: 10_000_000 },
          ],
        });
      });
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402, {
          alternativeModels: ['c', 'b', 'a'],
        }),
      );
      const cost = query(root, '[data-testid="indicative-cost"]').textContent;
      expect(cost.replace(/\s+/g, ' ').trim()).toBe('~10 pontos por mensagem, mais avançada');

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Claude (~10 pontos), Claude (~10 pontos, intermediária), Claude (~10 pontos, mais avançada).',
      );
    });

    it('erro no meio do stream aparece em pt-BR', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'error', code: 'MODEL_UNAVAILABLE', message: 'x' });
        return Promise.resolve();
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(
        'Este modelo está indisponível no momento.',
      );
    });

    it('recusa da verificação no stream mostra a mensagem da API (#57)', async () => {
      const { api, root, update } = await render();
      const refusal =
        'Não posso atender a essa solicitação. Posso ajudar com outro assunto permitido.';
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'error', code: 'REQUEST_REFUSED', message: refusal });
        return Promise.resolve();
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(query(root, '[data-testid="chat-error"]').textContent).toContain(refusal);
    });

    it('enquanto a resposta é gerada e verificada, avisa a espera sem prometer streaming', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        return new Promise(() => undefined);
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(root.textContent).toContain('Gerando e verificando a resposta…');
      const texts = Array.from(root.querySelectorAll('[data-testid="message-text"]'));
      expect(texts.map((p) => p.textContent)).toEqual(['Oi']);
    });

    it('o done avisa da troca de modelo antes de a mensagem gravada chegar (#131)', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'delta', text: 'Olá' });
        onEvent({
          type: 'done',
          emptyResponse: false,
          fallback: { requested: 'claude', served: 'gemini' },
        });
        return Promise.resolve();
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      const notice = query(root, '[data-testid="fallback-notice"]');
      expect(notice.textContent).toContain('Esta resposta é do Gemini');
      const article = required(notice.closest('article'));
      const text = required(article.querySelector('[data-testid="message-text"]'));
      expect(text.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('outro modelo respondeu: o seletor segue no modelo que a pessoa escolheu (#131)', async () => {
      const { api, data, root, update } = await render();
      query(root, '[role="combobox"]').click();
      await update();
      required(
        Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
          o.textContent.includes('GPT'),
        ),
      ).click();
      await update();
      const fallback = { requested: 'gpt', served: 'claude' } as const;
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'delta', text: 'Olá' });
        onEvent({ type: 'done', emptyResponse: false, fallback });
        return Promise.resolve();
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      required(data.messages$.get('c1')).next([
        { id: 'u', role: 'user', content: 'Oi', status: 'complete' },
        { id: 'a', role: 'assistant', content: 'Olá', status: 'complete', fallback },
      ]);
      await update();

      const combobox = query(root, '[role="combobox"]');
      expect(combobox.textContent).toContain('GPT');
      expect(combobox.textContent).not.toContain('Claude');
      typeDraft(root, 'De novo');
      await update();
      sendButton(root).click();
      await update();
      expect(required(api.sendMessage.mock.calls[1])[1]).toMatchObject({ modelId: 'm0' });
    });

    it('resposta vazia avisa que o consumo foi estornado', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'done', emptyResponse: true });
        return Promise.resolve();
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(root.textContent).toContain('O modelo não gerou resposta; o consumo foi estornado.');
    });

    it('eventos atrasados de um envio parado não prendem a tela à conversa antiga', async () => {
      const { api, data, root, update } = await render();
      let lateEmit!: (event: StreamEvent) => void;
      api.sendMessage.mockImplementationOnce((_id, _request, onEvent, s) => {
        lateEmit = onEvent;
        return new Promise((resolve) => {
          s.addEventListener('abort', () => {
            resolve();
          });
        });
      });

      typeDraft(root, 'Primeira');
      await update();
      sendButton(root).click();
      await update();
      buttonByText(root, 'Parar').click();
      await update();
      buttonByText(root, 'Novo chat').click();
      await update();
      api.sendMessage.mockImplementationOnce(() => new Promise(() => undefined));
      sendButton(root).click();
      await update();
      // O próximo rascunho, escrito enquanto o segundo envio corre (#121).
      typeDraft(root, 'Rascunho');
      await update();

      lateEmit({
        type: 'start',
        conversationId: 'antiga',
        userMessageId: 'u-old',
        assistantMessageId: 'a-old',
      });
      lateEmit({ type: 'delta', text: 'resposta velha' });
      lateEmit({ type: 'error', code: 'MODEL_UNAVAILABLE', message: 'x' });
      await update();

      expect(data.messages).not.toHaveBeenCalledWith('antiga');
      expect(root.textContent).not.toContain('resposta velha');
      expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
      expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe('Rascunho');
    });

    it('Parar aborta o envio em andamento', async () => {
      const { api, root, update } = await render();
      let signal!: AbortSignal;
      api.sendMessage.mockImplementation((_id, _request, onEvent, s) => {
        signal = s;
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        return new Promise((resolve) => {
          s.addEventListener('abort', () => {
            resolve();
          });
        });
      });

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();
      buttonByText(root, 'Parar').click();
      await update();

      expect(signal.aborted).toBe(true);
      expect(root.textContent).not.toContain('Parar');
      typeDraft(root, 'Outra');
      await update();
      expect(sendButton(root).disabled).toBe(false);
    });
  });

  describe('histórico', () => {
    const LIST: ConversationSummary[] = [
      { id: 'c1', title: 'Receitas', updatedAt: null },
      { id: 'c2', title: 'Viagem', updatedAt: null },
    ];

    it('diferencia lista vazia de falha ao carregar', async () => {
      const empty = await render();
      empty.data.conversations$.next([]);
      await empty.update();
      expect(empty.root.textContent).toContain('Nenhuma conversa ainda.');

      TestBed.resetTestingModule();
      const failed = await render();
      failed.data.conversations$.error(new Error('offline'));
      await failed.update();
      expect(failed.root.textContent).toContain('Não foi possível carregar as conversas.');
    });

    it('abre a conversa e mostra as mensagens com o status', async () => {
      const { data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();

      buttonByText(root, 'Receitas').click();
      await update();
      required(data.messages$.get('c1')).next([
        { id: 'm1', role: 'user', content: 'Oi', status: 'complete' },
        { id: 'm2', role: 'assistant', content: 'Olá', status: 'interrupted' },
      ]);
      await update();

      expect(data.messages).toHaveBeenCalledWith('c1');
      expect(root.textContent).toContain('Olá');
      expect(root.textContent).toContain('Resposta interrompida');
    });

    it('avisa, na própria resposta, quando outro modelo respondeu (#131)', async () => {
      const { data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();
      buttonByText(root, 'Receitas').click();
      await update();
      required(data.messages$.get('c1')).next([
        { id: 'm1', role: 'user', content: 'Oi', status: 'complete' },
        {
          id: 'm2',
          role: 'assistant',
          content: 'Olá',
          status: 'complete',
          fallback: { requested: 'gpt', served: 'claude' },
        },
        { id: 'm3', role: 'user', content: 'E agora?', status: 'complete' },
        { id: 'm4', role: 'assistant', content: 'Sigo aqui', status: 'complete' },
      ]);
      await update();

      const notices = root.querySelectorAll('[data-testid="fallback-notice"]');
      expect(notices).toHaveLength(1);
      const notice = required(notices[0] as HTMLElement | undefined);
      expect(notice.textContent.trim()).toBe(
        'O modelo que você escolheu (GPT) não respondeu. Esta resposta é do Claude e foi cobrada pelo preço dele.',
      );
      const article = required(notice.closest('article'));
      expect(article.textContent).toContain('Olá');
      // Depois do texto: não o empurra, e é acréscimo no fim do log.
      const text = required(article.querySelector('[data-testid="message-text"]'));
      expect(text.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // O log é a região viva; um papel próprio anunciaria duas vezes.
      expect(notice.hasAttribute('role')).toBe(false);
    });

    it('resposta com erro (inclusive retida na verificação) aparece como não entregue', async () => {
      const { data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();

      buttonByText(root, 'Receitas').click();
      await update();
      required(data.messages$.get('c1')).next([
        { id: 'm1', role: 'user', content: 'Oi', status: 'complete' },
        { id: 'm2', role: 'assistant', content: '', status: 'error' },
      ]);
      await update();

      expect(root.textContent).toContain('Resposta não entregue.');
      expect(root.textContent).not.toContain('falhou no meio');
      // Resposta sem texto não deixa um parágrafo vazio no lugar.
      const texts = Array.from(root.querySelectorAll('[data-testid="message-text"]'));
      expect(texts.map((p) => p.textContent)).toEqual(['Oi']);
    });

    it('renomeia a conversa', async () => {
      const { api, data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();

      query(root, 'button[aria-label="Renomear Receitas"]').click();
      await update();
      const field = query(root, 'input[name="title"]') as HTMLInputElement;
      expect(document.activeElement).toBe(field);
      field.value = 'Bolos';
      field.dispatchEvent(new Event('input'));
      buttonByText(root, 'Salvar').click();
      await update();

      expect(api.renameConversation).toHaveBeenCalledWith('c1', 'Bolos');
    });

    it('apaga só depois de confirmar no modal do projeto', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm');
      const { api, data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();

      query(root, 'button[aria-label="Apagar Viagem"]').click();
      await update();
      expect(api.deleteConversation).not.toHaveBeenCalled();
      expect(query(root, '[role="dialog"]').textContent).toContain('Apagar a conversa?');

      buttonByText(root, 'Apagar').click();
      await update();

      expect(api.deleteConversation).toHaveBeenCalledWith('c2');
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(root.querySelector('[role="dialog"]')).toBeNull();
    });

    it('no celular, apagar a conversa aberta fecha o painel e foca o botão Conversas', async () => {
      const { data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      buttonByText(root, 'Viagem').click();
      await update();
      toggle.click();
      await update();

      query(root, 'button[aria-label="Apagar Viagem"]').click();
      await update();
      buttonByText(root, 'Apagar').click();
      await update();
      data.conversations$.next(LIST.filter((c) => c.id !== 'c2'));
      await update();

      // O Novo chat ficou dentro do painel fechado: o foco vai para algo visível.
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(toggle);
    });

    it('no celular, falha ao apagar fecha o painel e foca o botão Conversas (#64)', async () => {
      const { api, data, root, update } = await render((a) => {
        a.deleteConversation.mockRejectedValue(new TypeError('Failed to fetch'));
      });
      data.conversations$.next(LIST);
      await update();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      const trigger = query(root, 'button[aria-label="Apagar Viagem"]');
      trigger.focus();
      trigger.click();
      await update();

      buttonByText(root, 'Apagar').click();
      await update();

      expect(api.deleteConversation).toHaveBeenCalledWith('c2');
      expect(query(root, '[data-testid="chat-error"]')).toBeTruthy();
      expect(root.querySelector('[role="dialog"]')).toBeNull();
      // O erro fechou o painel: o foco não pode ficar no ✕ escondido nele.
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(toggle);
    });

    it('no desktop, falha ao apagar devolve o foco a quem abriu o diálogo (#64)', async () => {
      const { data, root, update } = await render((a) => {
        a.deleteConversation.mockRejectedValue(new TypeError('Failed to fetch'));
      });
      data.conversations$.next(LIST);
      await update();
      // Na coluna lateral o painel fica à vista sem ter sido aberto pelo botão.
      const trigger = query(root, 'button[aria-label="Apagar Viagem"]');
      trigger.focus();
      trigger.click();
      await update();

      buttonByText(root, 'Apagar').click();
      await update();

      expect(query(root, '[data-testid="chat-error"]')).toBeTruthy();
      expect(document.activeElement).toBe(trigger);
    });

    it('depois de apagar, o foco vai para o Novo chat (o gatilho sumiu)', async () => {
      const { data, root, update } = await render();
      data.conversations$.next(LIST);
      await update();

      const trigger = query(root, 'button[aria-label="Apagar Viagem"]');
      trigger.focus();
      trigger.click();
      await update();
      buttonByText(root, 'Apagar').click();
      await update();
      data.conversations$.next(LIST.filter((c) => c.id !== 'c2'));
      await update();

      expect(document.activeElement).toBe(buttonByText(root, 'Novo chat'));
    });
  });

  describe('compositor (#62)', () => {
    it('Enter envia uma única mensagem sem quebrar linha', async () => {
      const { api, root, update } = await render();
      typeDraft(root, 'Oi');
      await update();

      const prevented = pressKey(root, { key: 'Enter' });
      await update();

      expect(prevented).toBe(true);
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
      expect(required(api.sendMessage.mock.calls[0])[1]).toMatchObject({ content: 'Oi' });
    });

    it('Shift+Enter quebra linha sem enviar', async () => {
      const { api, root, update } = await render();
      typeDraft(root, 'Oi');
      await update();

      const prevented = pressKey(root, { key: 'Enter', shiftKey: true });
      await update();

      expect(prevented).toBe(false);
      expect(api.sendMessage).not.toHaveBeenCalled();
    });

    it('Enter durante a composição do IME não envia', async () => {
      const { api, root, update } = await render();
      typeDraft(root, 'かな');
      await update();

      const prevented = pressKey(root, { key: 'Enter', isComposing: true });
      await update();

      expect(prevented).toBe(false);
      expect(api.sendMessage).not.toHaveBeenCalled();
    });

    it('Enter com keyCode 229 (IME no Safari) não envia', async () => {
      const { api, root, update } = await render();
      typeDraft(root, 'かな');
      await update();

      // O Safari só sinaliza o IME pelo `keyCode` legado.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      const prevented = pressKey(root, { key: 'Enter', keyCode: 229 });
      await update();

      expect(prevented).toBe(false);
      expect(api.sendMessage).not.toHaveBeenCalled();
    });

    it('Enter entre compositionstart e compositionend não envia; depois envia', async () => {
      const { api, root, update } = await render();
      typeDraft(root, 'かな');
      await update();
      const box = query(root, 'textarea');

      box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      expect(pressKey(root, { key: 'Enter' })).toBe(false);
      await update();
      expect(api.sendMessage).not.toHaveBeenCalled();

      box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      pressKey(root, { key: 'Enter' });
      await update();
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('Enter com o campo vazio ou só com espaços não envia', async () => {
      const { api, root, update } = await render();
      pressKey(root, { key: 'Enter' });
      typeDraft(root, '   \n  ');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();

      expect(api.sendMessage).not.toHaveBeenCalled();
    });

    it('Enter repetido ou com resposta em andamento não duplica o envio', async () => {
      const { api, root, update } = await render();
      let fail!: (error: Error) => void;
      api.sendMessage.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
      typeDraft(root, 'Oi');
      await update();

      pressKey(root, { key: 'Enter' });
      pressKey(root, { key: 'Enter' });
      await update();
      sendButton(root).click();
      pressKey(root, { key: 'Enter' });
      await update();

      expect(api.sendMessage).toHaveBeenCalledTimes(1);
      expect(sendButton(root).disabled).toBe(true);

      // Em falha, o botão volta a valer.
      fail(new TypeError('Failed to fetch'));
      await update();
      expect(sendButton(root).disabled).toBe(false);
    });

    it('falha de rede no envio por Enter preserva o texto digitado', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockRejectedValue(new TypeError('Failed to fetch'));
      typeDraft(root, 'Texto longo\ncom duas linhas');
      await update();

      pressKey(root, { key: 'Enter' });
      await update();

      expect(root.querySelector('[data-testid="chat-error"]')).not.toBeNull();
      expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe(
        'Texto longo\ncom duas linhas',
      );
    });

    it('o seletor de modelo fica no compositor, junto ao Enviar, com rótulo', async () => {
      const { root } = await render();
      const combobox = query(root, '[role="combobox"]');
      const composer = required(query(root, 'textarea').closest('form'));
      const actions = query(composer, '[data-testid="composer-actions"]');

      expect(actions.contains(combobox)).toBe(true);
      expect(actions.contains(sendButton(root))).toBe(true);
      expect(root.querySelector('header [role="combobox"]')).toBeNull();
      const labelId = required(combobox.getAttribute('aria-labelledby')).split(' ')[0];
      expect(root.querySelector(`#${required(labelId)}`)?.textContent.trim()).toBe('Modelo');
      expect(composer.contains(query(root, '[data-testid="indicative-cost"]'))).toBe(true);
    });

    it('falha ao carregar os modelos aparece no compositor, com nova tentativa', async () => {
      const { api, root, update } = await render((a) => {
        a.catalog.mockRejectedValueOnce(new Error('offline'));
      });
      const composer = required(query(root, 'textarea').closest('form'));

      expect(composer.textContent).toContain('Não foi possível carregar os modelos.');
      buttonByText(composer, 'Tentar de novo').click();
      await update();

      expect(api.catalog).toHaveBeenCalledTimes(2);
      expect(composer.querySelector('[role="combobox"]')).not.toBeNull();
    });

    it('as mensagens rolam numa região própria, separada do compositor', async () => {
      const { root } = await render();
      const log = query(root, '[aria-label="Mensagens"]');
      const composer = required(query(root, 'textarea').closest('form'));

      expect(log.getAttribute('role')).toBe('log');
      expect(log.getAttribute('aria-live')).toBe('polite');
      // Região rolável alcançável pelo teclado.
      expect(log.getAttribute('tabindex')).toBe('0');
      expect(log.contains(composer)).toBe(false);
      expect(composer.contains(log)).toBe(false);
    });

    describe('acompanhamento da resposta', () => {
      /** Simula o layout que o jsdom não calcula: altura do conteúdo e da janela. */
      function layout(log: HTMLElement, scrollHeight: number, clientHeight = 400): void {
        Object.defineProperty(log, 'scrollHeight', { configurable: true, value: scrollHeight });
        Object.defineProperty(log, 'clientHeight', { configurable: true, value: clientHeight });
      }

      async function streaming() {
        const rendered = await render();
        let emit!: (event: StreamEvent) => void;
        rendered.api.sendMessage.mockImplementation((_id, _request, onEvent) => {
          emit = onEvent;
          return new Promise(() => undefined);
        });
        const log = query(rendered.root, '[aria-label="Mensagens"]');
        layout(log, 1000);
        typeDraft(rendered.root, 'Oi');
        await rendered.update();
        pressKey(rendered.root, { key: 'Enter' });
        await rendered.update();
        return {
          ...rendered,
          log,
          emit: (e: StreamEvent) => {
            emit(e);
          },
        };
      }

      it('ao enviar, leva a conversa ao fim', async () => {
        const { log } = await streaming();
        expect(log.scrollTop).toBe(1000);
      });

      it('quem está no fim acompanha o conteúdo novo', async () => {
        const { log, emit, update } = await streaming();
        log.scrollTop = 600; // 600 + 400 = fim
        log.dispatchEvent(new Event('scroll'));

        layout(log, 2000);
        emit({ type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' });
        emit({ type: 'delta', text: 'Resposta longa' });
        await update();

        expect(log.scrollTop).toBe(2000);
      });

      it('quem subiu para ler não é levado ao fim', async () => {
        const { log, emit, update } = await streaming();
        log.scrollTop = 100;
        log.dispatchEvent(new Event('scroll'));

        layout(log, 2000);
        emit({ type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' });
        emit({ type: 'delta', text: 'Resposta longa' });
        await update();

        expect(log.scrollTop).toBe(100);
      });

      it('o aviso de estorno leva o log ao fim, mesmo com as mensagens gravadas antes do done (#64)', async () => {
        const { data, log, emit, update } = await streaming();
        emit({ type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' });
        await update();
        // As mensagens gravadas chegam do Firestore antes do evento final.
        required(data.messages$.get('c1')).next([
          { id: 'u', role: 'user', content: 'Oi', status: 'complete' },
          { id: 'a', role: 'assistant', content: '', status: 'complete' },
        ]);
        await update();
        expect(log.scrollTop).toBe(1000);

        // O aviso aumenta o conteúdo sem nova emissão de mensagens.
        layout(log, 1200);
        emit({ type: 'done', emptyResponse: true });
        await update();

        expect(query(log, '[data-testid="chat-notice"]').textContent).toContain('estornado');
        expect(log.scrollTop).toBe(1200);
      });

      it('o aviso de estorno aparece mesmo com o usuário lendo acima (#64)', async () => {
        const { log, emit, update } = await streaming();
        emit({ type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' });
        await update();
        log.scrollTop = 100;
        log.dispatchEvent(new Event('scroll'));

        layout(log, 1200);
        emit({ type: 'done', emptyResponse: true });
        await update();

        expect(log.scrollTop).toBe(1200);
      });

      it('abrir outra conversa leva ao fim dela, mesmo depois de subir na anterior', async () => {
        const { data, root, update } = await render();
        data.conversations$.next([
          { id: 'c1', title: 'Receitas', updatedAt: null },
          { id: 'c2', title: 'Viagem', updatedAt: null },
        ]);
        await update();
        const log = query(root, '[aria-label="Mensagens"]');
        layout(log, 1000);
        log.scrollTop = 0;
        log.dispatchEvent(new Event('scroll'));

        buttonByText(root, 'Viagem').click();
        await update();
        layout(log, 3000);
        required(data.messages$.get('c2')).next([
          { id: 'm1', role: 'user', content: 'Oi', status: 'complete' },
        ]);
        await update();

        expect(log.scrollTop).toBe(3000);
      });
    });

    it('o cabeçalho mostra a conversa aberta, ou Novo chat', async () => {
      const { data, root, update } = await render();
      data.conversations$.next([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
      await update();
      const title = () => query(root, 'main header h1').textContent.trim();

      expect(title()).toBe('Novo chat');
      buttonByText(root, 'Receitas').click();
      await update();
      expect(title()).toBe('Receitas');
    });

    describe('títulos da página (#73)', () => {
      it('o título da conversa é o único h1, no cabeçalho sempre visível', async () => {
        const { root } = await render();
        const h1s = Array.from(root.querySelectorAll('h1, [role="heading"][aria-level="1"]'));
        expect(h1s).toHaveLength(1);
        // O painel de conversas fica oculto no celular: o h1 não pode morar nele.
        expect(h1s[0]?.closest('main header')).not.toBeNull();
        expect(h1s[0]?.closest('aside')).toBeNull();
      });

      it('no celular, "Conversas" e "Saldo:" somem da tela, mas não do leitor de tela (#95)', async () => {
        const { root } = await render();
        const toggle = query(root, 'button[aria-label="Conversas"]');
        expect(query(toggle, 'svg').getAttribute('aria-hidden')).toBe('true');
        expect(toggle.title).toBe('Conversas');

        const pill = query(root, '[data-testid="balance"]');
        expect(pill.getAttribute('role')).toBe('group');
        expect(pill.getAttribute('aria-label')).toBe('Saldo');
        const balance = query(pill, 'span');
        expect(balance.textContent.trim()).toBe('Saldo:');
        expect(balance.classList).toContain('sr-only');
        expect(balance.classList).toContain('md:not-sr-only');
      });

      it('o h1 mantém o visual do antigo h2 do cabeçalho', async () => {
        const { root } = await render();
        expect(query(root, 'main header h1').className).toBe(
          'min-w-0 flex-1 truncate text-sm font-medium',
        );
      });

      it('a resposta em Markdown continua a hierarquia sem pular nível', async () => {
        const { data, root, update } = await render();
        data.conversations$.next([{ id: 'c1', title: 'Plano', updatedAt: null }]);
        await update();
        buttonByText(root, 'Plano').click();
        await update();
        required(data.messages$.get('c1')).next([
          { id: 'm1', role: 'user', content: '# Não vira título', status: 'complete' },
          {
            id: 'm2',
            role: 'assistant',
            content: '# Plano\n\n## Semana 1\n\n#### Revisão\n\n# Fim',
            status: 'complete',
          },
        ]);
        await update();

        const levels = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((h) =>
          Number(h.tagName.slice(1)),
        );
        expect(levels).toEqual([1, 2, 3, 4, 2]);
      });

      it('o nome do app segue no painel, sem competir como título', async () => {
        const { root } = await render();
        const aside = query(root, 'aside');
        expect(aside.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]')).toBeNull();
        const brand = query(aside, '[data-testid="app-name"]');
        expect(brand.textContent.trim()).toBe('javi-chat');
        expect(brand.className).toBe('text-lg font-semibold tracking-tight');
      });
    });

    it('conversa vazia convida a começar e some ao enviar', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation(() => new Promise(() => undefined));
      const empty = () => root.querySelector('[data-testid="empty-chat"]');

      expect(empty()?.textContent).toContain('Como posso ajudar?');
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();
      expect(empty()).toBeNull();
    });

    it('no celular, a lista de conversas abre e fecha pelo botão Conversas', async () => {
      const { data, root, update } = await render();
      data.conversations$.next([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
      await update();
      const toggle = buttonByText(root, 'Conversas');

      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      toggle.click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');

      // Escolher uma conversa fecha a lista e mostra o chat.
      buttonByText(root, 'Receitas').click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    it('no celular, abrir o seletor de modelo fecha a lista de conversas (#71)', async () => {
      const { root, update } = await render();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');

      query(root, '[role="combobox"]').click();
      await update();

      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(root.querySelector('[role="listbox"]')).not.toBeNull();
    });

    it('o botão Conversas controla o painel que ele abre, por um ID único (#64)', async () => {
      const { data, root, update } = await render();
      data.conversations$.next([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
      await update();
      const toggle = buttonByText(root, 'Conversas');
      const panel = required(query(root, 'nav[aria-label="Conversas"]').closest('aside'));
      const controls = required(toggle.getAttribute('aria-controls'), 'aria-controls');

      // Aponta para o <aside> que o botão mostra e esconde, não para a lista dentro dele.
      expect(controls).not.toBe('');
      expect(panel.id).toBe(controls);
      expect(document.querySelectorAll(`[id="${controls}"]`)).toHaveLength(1);
      // O estado expandido acompanha a abertura real do painel.
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(panel.classList).toContain('hidden');
      toggle.click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(panel.classList).not.toContain('hidden');
      toggle.click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(panel.classList).toContain('hidden');
    });

    it('cada instância da página usa um ID próprio para o painel (#64)', async () => {
      const first = await render();
      const second = TestBed.createComponent(ChatPage);
      await settle(second);
      const ids = [first.root, second.nativeElement as HTMLElement].map((root) =>
        buttonByText(root, 'Conversas').getAttribute('aria-controls'),
      );
      expect(ids[0]).not.toBe(ids[1]);
    });

    it('no celular, enviar fecha a lista de conversas', async () => {
      const { root, update } = await render();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      typeDraft(root, 'Oi');
      await update();

      pressKey(root, { key: 'Enter' });
      await update();

      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    it('o campo cresce com o texto e volta ao tamanho inicial quando esvazia', async () => {
      const { api, root, update } = await render();
      let emit!: (event: StreamEvent) => void;
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        emit = onEvent;
        return new Promise(() => undefined);
      });
      const box = query(root, 'textarea');
      // O jsdom não calcula layout: a altura do conteúdo vem do teste.
      let contentHeight = 120;
      Object.defineProperty(box, 'scrollHeight', {
        configurable: true,
        get: () => contentHeight,
      });

      typeDraft(root, 'Linha 1\nLinha 2\nLinha 3\nLinha 4');
      await update();
      expect(box.style.height).toBe('120px');

      contentHeight = 48;
      pressKey(root, { key: 'Enter' });
      emit({ type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' });
      await update();
      expect((box as HTMLTextAreaElement).value).toBe('');
      expect(box.style.height).toBe('48px');
    });

    it('no celular, a lista aberta sobrepõe o chat sem empurrar o compositor (B1)', async () => {
      const { data, root, update } = await render();
      data.conversations$.next(
        Array.from({ length: 30 }, (_, i) => ({
          id: `c${String(i)}`,
          title: `Conversa ${String(i)}`,
          updatedAt: null,
        })),
      );
      await update();
      buttonByText(root, 'Conversas').click();
      typeDraft(root, Array.from({ length: 60 }, (_, i) => `linha ${String(i)}`).join('\n'));
      await update();

      // O jsdom não mede layout: o teste fixa a estrutura que garante o
      // comportamento, e a captura em 360x740 no Chromium confere o resultado.
      const nav = query(root, 'nav[aria-label="Conversas"]');
      const panel = required(nav.closest('aside'));
      const main = query(root, 'main');
      // No celular, marca, Minha conta, Novo chat e lista formam um painel
      // sobreposto, abaixo do cabeçalho, com altura limitada e rolagem própria.
      expect(panel.classList).toContain('absolute');
      expect(panel.classList).toContain('top-12');
      expect(panel.classList).toContain('max-h-[40dvh]');
      expect(panel.classList).toContain('overflow-y-auto');
      expect(panel.contains(buttonByText(root, 'Novo chat'))).toBe(true);
      // Fora do celular o painel volta a ser a coluna lateral.
      expect(panel.classList).toContain('md:static');
      // O botão Conversas fica no cabeçalho do chat, de altura fixa, que é a
      // única barra acima das mensagens no celular.
      const header = query(main, 'header');
      expect(header.classList).toContain('h-12');
      expect(header.contains(buttonByText(root, 'Conversas'))).toBe(true);
      // Campo com teto menor no celular, para o seletor e o Enviar caberem.
      const box = query(root, 'textarea');
      expect(box.classList).toContain('max-h-[25dvh]');
      // Volta a 40dvh só no breakpoint em que a lista vai para a lateral.
      expect(box.classList).toContain('md:max-h-[40dvh]');
      expect(box.classList).not.toContain('sm:max-h-[40dvh]');
      // Em tela baixa (teclado virtual, paisagem), o teto cai mais e sobra log.
      expect(box.classList).toContain('[@media(max-height:480px)]:max-h-[15dvh]');
      // O log cede espaço primeiro: altura mínima nele empurraria o compositor
      // para fora quando a altura útil diminui (teclado virtual, paisagem).
      const log = query(root, '[aria-label="Mensagens"]');
      expect(log.classList).toContain('min-h-0');
      expect(log.classList).not.toContain('min-h-24');
    });

    it('Escape fecha a lista de conversas e devolve o foco ao botão Conversas', async () => {
      const { data, root, update } = await render();
      data.conversations$.next([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
      await update();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      const item = buttonByText(root, 'Receitas');
      item.focus();

      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await update();

      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(toggle);
    });

    it('Escape com o diálogo de apagar aberto não mexe na lista', async () => {
      const { data, root, update } = await render();
      data.conversations$.next([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
      await update();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      query(root, 'button[aria-label="Apagar Receitas"]').click();
      await update();

      query(root, '[role="dialog"]').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await update();

      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    it('o contêiner raiz corta sem rolar: nada desloca a tela na horizontal (#92, Lupa)', async () => {
      const { root } = await render();

      // overflow: hidden ainda aceita rolagem por foco ou scrollIntoView; clip não.
      const shell = required(root.querySelector('app-chat > div, :scope > div'));
      expect(shell.classList).toContain('overflow-clip');
      expect(shell.classList).not.toContain('overflow-hidden');
    });

    it('a coluna do chat tem só cabeçalho, log e formulário; os avisos rolam com o log', async () => {
      const { api, data, root, update } = await render();
      api.sendMessage.mockRejectedValue(new TypeError('Failed to fetch'));
      data.freeQuotaDay$.next(todayInSaoPaulo());
      data.conversations$.next([{ id: 'c1', title: 'Longa', updatedAt: null }]);
      await update();
      buttonByText(root, 'Longa').click();
      await update();
      // Contexto do Claude: 100 tokens; acima de 50% aparece o aviso de conversa longa.
      required(data.messages$.get('c1')).next([
        { id: 'm1', role: 'user', content: 'a'.repeat(150), status: 'complete' },
      ]);
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();

      // O jsdom não mede layout: o teste fixa a estrutura, e as medidas em
      // 360x420, 740x360 e 360x740 ficam no PR.
      const main = query(root, 'main');
      const log = query(root, '[aria-label="Mensagens"]');
      const form = required(query(root, 'textarea').closest('form'));
      // Cota e conversa longa não disputam altura com o log: rolam dentro dele.
      expect(log.contains(query(root, '[data-testid="free-quota"]'))).toBe(true);
      expect(log.contains(query(root, '[data-testid="long-conversation"]'))).toBe(true);
      // O log ocupa a coluna até o pé; o formulário (com o aviso do teclado)
      // flutua sobre a base dele (#71).
      expect(Array.from(main.children)).toEqual([query(main, 'header'), log, form]);
      expect(log.classList).toContain('min-h-0');
      expect(log.classList).toContain('flex-1');
      expect(form.classList).toContain('absolute');
      expect(form.contains(query(root, '#draft-hint'))).toBe(true);
      // A recusa (a do CVV ocupa várias linhas) fica inteira no fim do log, em
      // vez de tirar altura fixa do log acima do campo.
      const alert = query(root, '[data-testid="chat-error"]');
      expect(log.contains(alert)).toBe(true);
      expect(form.contains(alert)).toBe(false);
    });

    it('o estorno de resposta vazia também aparece dentro do log', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'done', emptyResponse: true });
        return Promise.resolve();
      });
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();

      const notice = query(root, '[data-testid="chat-notice"]');
      expect(notice.textContent).toContain('o consumo foi estornado');
      expect(query(root, '[aria-label="Mensagens"]').contains(notice)).toBe(true);
    });

    it('um erro novo leva o log ao fim, mesmo com o usuário lendo acima', async () => {
      const { api, root, update } = await render();
      let fail!: (error: Error) => void;
      api.sendMessage.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
      const log = query(root, '[aria-label="Mensagens"]');
      Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 });
      let height = 500;
      Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => height });
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();
      log.scrollTop = 0;
      log.dispatchEvent(new Event('scroll'));

      height = 800;
      fail(new TypeError('Failed to fetch'));
      await update();

      expect(log.scrollTop).toBe(800);
    });

    it('o erro é anunciado por uma região viva só, a do log', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockRejectedValue(new TypeError('Failed to fetch'));
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();

      const error = query(root, '[data-testid="chat-error"]');
      expect(liveRegionsOf(error)).toEqual([query(root, '[aria-label="Mensagens"]')]);
      // Nenhuma outra região viva repete o texto do erro.
      const message = error.textContent.trim();
      const others = Array.from(
        root.querySelectorAll('[aria-live], [role="alert"], [role="status"]'),
      ).filter((el) => !el.contains(error) && el.textContent.includes(message));
      expect(others).toEqual([]);
    });

    it('o aviso de estorno é anunciado pela região de status, dentro do log (#132)', async () => {
      const { api, root, update } = await render();
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u',
          assistantMessageId: 'a',
        });
        onEvent({ type: 'done', emptyResponse: true });
        return Promise.resolve();
      });
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();

      // A mais próxima é quem anuncia; nenhuma fora do log repete o texto.
      const notice = query(root, '[data-testid="chat-notice"]');
      expect(liveRegionsOf(notice)).toEqual([
        query(root, '[data-testid="chat-notice-region"]'),
        query(root, '[aria-label="Mensagens"]'),
      ]);
      const others = Array.from(
        root.querySelectorAll('[aria-live], [role="alert"], [role="status"]'),
      ).filter((el) => !el.contains(notice) && el.textContent.includes(notice.textContent.trim()));
      expect(others).toEqual([]);
    });

    it('um erro novo fecha a lista de conversas no celular (B3)', async () => {
      const { api, root, update } = await render();
      let fail!: (error: Error) => void;
      api.sendMessage.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
      typeDraft(root, 'Oi');
      await update();
      pressKey(root, { key: 'Enter' });
      await update();
      const toggle = buttonByText(root, 'Conversas');
      toggle.click();
      await update();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');

      fail(new TypeError('Failed to fetch'));
      await update();

      expect(query(root, '[data-testid="chat-error"]')).toBeTruthy();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    it('mostra junto ao campo o aviso de Enter e Shift+Enter', async () => {
      const { root } = await render();
      const box = query(root, 'textarea');
      const hintId = required(box.getAttribute('aria-describedby'));
      const hint = query(root, `#${hintId}`);

      expect(hint.textContent.trim()).toBe('Enter para enviar · Shift+Enter para quebrar linha');
      expect(hint.closest('form')).toBe(box.closest('form'));
    });
  });

  describe('compositor flutuante (#71)', () => {
    /** ResizeObserver controlado: o jsdom não tem nem mede layout. */
    class FakeResizeObserver {
      static last: FakeResizeObserver | null = null;
      readonly targets: Element[] = [];
      constructor(private readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.last = this;
      }
      observe(target: Element): void {
        this.targets.push(target);
      }
      unobserve(): void {
        /* sem efeito no teste */
      }
      disconnect(): void {
        this.targets.length = 0;
      }
      /** Simula o compositor com a altura dada. */
      resize(height: number): void {
        for (const target of this.targets) {
          Object.defineProperty(target, 'offsetHeight', { configurable: true, value: height });
        }
        this.callback([], this);
      }
    }

    beforeEach(() => {
      FakeResizeObserver.last = null;
      vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function observer(): FakeResizeObserver {
      return required(FakeResizeObserver.last, 'ResizeObserver');
    }

    it('ocupa toda a largura da região do chat, só com padding lateral, e flutua sobre o log', async () => {
      const { root } = await render();
      const main = query(root, 'main');
      const form = required(query(root, 'textarea').closest('form'));
      const card = required(query(root, 'textarea').parentElement);

      // O jsdom não mede layout: o teste fixa as classes, e as capturas em
      // 1440 e 360 px conferem o resultado.
      expect(main.classList).toContain('relative');
      expect(form.classList).toContain('absolute');
      expect(form.classList).toContain('inset-x-0');
      expect(form.classList).toContain('bottom-0');
      expect(form.className).not.toMatch(/max-w-/);
      expect(form.classList).toContain('px-3');
      expect(form.classList).toContain('sm:px-4');
      // Caixa flutuante: cantos arredondados, borda sutil e sombra leve.
      expect(card.classList).toContain('rounded-2xl');
      expect(card.classList).toContain('border-border-subtle');
      expect(card.classList).toContain('shadow-lg');
    });

    it('o compositor não cria contexto de empilhamento que prenda a lista de modelos', async () => {
      const { root, update } = await render();
      const aside = required(query(root, 'nav[aria-label="Conversas"]').closest('aside'));
      query(root, '[role="combobox"]').click();
      await update();
      // A camada da lista é o contêiner dela com o aviso da cota (#92).
      const popup = required(query(root, '[role="listbox"]').parentElement);

      // A lista (z-30) precisa ficar acima do painel de conversas (z-20): entre
      // ela e o contêiner comum aos dois, nenhum ancestral pode ter z-index.
      const zIndex = /(^|\s)z-/;
      expect(popup.className).toMatch(/(^|\s)z-30(\s|$)/);
      expect(aside.className).toMatch(/(^|\s)z-20(\s|$)/);
      for (let el = popup.parentElement; el && !el.contains(aside); el = el.parentElement) {
        expect(el.className, el.tagName).not.toMatch(zIndex);
      }
    });

    it('o log ganha folga inferior do tamanho do compositor', async () => {
      const { root, update } = await render();
      const form = required(query(root, 'textarea').closest('form'));
      const content = query(root, '[aria-label="Mensagens"] > div');
      expect(observer().targets).toEqual([form]);

      observer().resize(140);
      await update();
      expect(content.style.paddingBottom).toBe('164px');

      // Mensagem longa: o compositor cresce e a folga acompanha.
      observer().resize(300);
      await update();
      expect(content.style.paddingBottom).toBe('324px');
    });

    it('quem está no fim continua vendo a última mensagem quando o compositor cresce', async () => {
      const { root, update } = await render();
      const log = query(root, '[aria-label="Mensagens"]');
      Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(log, 'clientHeight', { configurable: true, value: 400 });

      observer().resize(200);
      await update();
      expect(log.scrollTop).toBe(1000);

      // Quem subiu para ler não é deslocado.
      log.scrollTop = 100;
      log.dispatchEvent(new Event('scroll'));
      observer().resize(260);
      await update();
      expect(log.scrollTop).toBe(100);
    });

    it('ignora a medida zero do compositor (ex.: fora do layout)', async () => {
      const { root, update } = await render();
      const content = query(root, '[aria-label="Mensagens"] > div');

      observer().resize(140);
      await update();
      observer().resize(0);
      await update();
      expect(content.style.paddingBottom).toBe('164px');
    });

    it('para de observar o compositor ao sair da página', async () => {
      const { fixture } = await render();
      const disconnect = vi.spyOn(observer(), 'disconnect');

      fixture.destroy();
      expect(disconnect).toHaveBeenCalledTimes(1);
    });

    it('sem ResizeObserver, o log mantém uma folga padrão', async () => {
      vi.stubGlobal('ResizeObserver', undefined);
      const { root } = await render();
      const content = query(root, '[aria-label="Mensagens"] > div');

      expect(content.classList).toContain('pb-48');
      expect(content.style.paddingBottom).toBe('');
    });
  });

  it('conversa longa avisa sobre o custo e oferece novo chat', async () => {
    const { data, root, update } = await render();
    data.conversations$.next([{ id: 'c1', title: 'Longa', updatedAt: null }]);
    await update();
    buttonByText(root, 'Longa').click();
    await update();
    // Contexto efetivo do Claude: 100 tokens; 50% = 50 tokens (~138 caracteres).
    required(data.messages$.get('c1')).next([
      { id: 'm1', role: 'user', content: 'a'.repeat(150), status: 'complete' },
    ]);
    await update();

    const warning = query(root, '[data-testid="long-conversation"]');
    expect(warning.textContent).toContain(
      'Esta conversa está longa: cada mensagem reenvia o histórico e custa mais pontos. Continuar em um novo chat economiza pontos.',
    );
    buttonByText(warning, 'Novo chat').click();
    await update();
    expect(root.querySelector('[data-testid="long-conversation"]')).toBeNull();
  });

  describe('Markdown nas respostas do assistente (#74)', () => {
    const MARKDOWN =
      '### Passos\n\n1. Use **farinha**\n   - peneirada\n2. Rode `npm test`\n\n```sh\nnpm run build\n```';

    async function withHistory(messages: ChatMessageView[]) {
      const rendered = await render();
      rendered.data.conversations$.next([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
      await rendered.update();
      buttonByText(rendered.root, 'Receitas').click();
      await rendered.update();
      required(rendered.data.messages$.get('c1')).next(messages);
      await rendered.update();
      return rendered;
    }

    function articles(root: HTMLElement): HTMLElement[] {
      return Array.from(root.querySelectorAll<HTMLElement>('[aria-label="Mensagens"] article'));
    }

    it('resposta gravada renderiza título, negrito, listas aninhadas, código inline e bloco', async () => {
      const { root } = await withHistory([
        { id: 'm1', role: 'user', content: 'Como?', status: 'complete' },
        { id: 'm2', role: 'assistant', content: MARKDOWN, status: 'complete' },
      ]);
      const reply = required(articles(root)[1]);

      expect(query(reply, 'h2').textContent.trim()).toBe('Passos');
      expect(query(reply, 'ol > li strong').textContent).toBe('farinha');
      expect(query(reply, 'ol > li > ul > li').textContent.trim()).toBe('peneirada');
      expect(query(reply, 'li code').textContent).toBe('npm test');
      expect(query(reply, 'pre code').textContent).toBe('npm run build');
      expect(reply.textContent).not.toContain('**');
      expect(reply.textContent).not.toContain('###');
    });

    it('mensagem do usuário continua texto puro, com a marcação visível', async () => {
      const { root } = await withHistory([
        { id: 'm1', role: 'user', content: '**oi** <b>x</b>', status: 'complete' },
      ]);
      const mine = required(articles(root)[0]);

      expect(query(mine, '[data-testid="message-text"]').textContent).toBe('**oi** <b>x</b>');
      expect(mine.querySelector('strong, b')).toBeNull();
    });

    it('status da resposta continua aparecendo abaixo do Markdown', async () => {
      const { root } = await withHistory([
        { id: 'm2', role: 'assistant', content: '**Parcial**', status: 'interrupted' },
      ]);
      const reply = required(articles(root)[0]);
      expect(query(reply, 'strong').textContent).toBe('Parcial');
      expect(reply.textContent).toContain('Resposta interrompida.');
    });

    it('HTML e links perigosos da resposta não viram elementos', async () => {
      const { root } = await withHistory([
        {
          id: 'm2',
          role: 'assistant',
          content:
            '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)> [x](javascript:alert(1))',
          status: 'complete',
        },
      ]);
      const reply = required(articles(root)[0]);
      expect(reply.querySelector('script, img, a')).toBeNull();
      expect(reply.textContent).toContain('<script>alert(1)</script>');
      expect(reply.textContent).toContain('[x](javascript:alert(1))');
    });

    it('a resposta em streaming renderiza Markdown em pedaços, com bloco de código aberto', async () => {
      const { api, root, update } = await render();
      let emit!: (event: StreamEvent) => void;
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        emit = onEvent;
        return new Promise(() => undefined);
      });
      typeDraft(root, '**Oi**');
      await update();
      sendButton(root).click();
      await update();
      emit({ type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' });

      emit({ type: 'delta', text: '## Código\n\nAssim **fun' });
      await update();
      const reply = () => required(articles(root)[1]);
      expect(query(reply(), 'h2').textContent.trim()).toBe('Código');
      expect(reply().textContent).toContain('**fun');

      emit({ type: 'delta', text: 'ciona**:\n\n```js\nconst a' });
      await update();
      expect(query(reply(), 'strong').textContent).toBe('funciona');
      const pre = query(reply(), 'pre');
      expect(pre.textContent).toBe('const a');

      emit({ type: 'delta', text: ' = 1;\n```' });
      await update();
      expect(query(reply(), 'pre')).toBe(pre);
      expect(pre.textContent).toBe('const a = 1;');

      // A mensagem do usuário, ainda pendente, segue literal.
      expect(query(required(articles(root)[0]), '[data-testid="message-text"]').textContent).toBe(
        '**Oi**',
      );
    });
  });

  describe('imagem (#83)', () => {
    const ENCODED: EncodedImage = {
      dataUrl: 'data:image/jpeg;base64,/9j/',
      mimeType: 'image/jpeg',
      width: 1568,
      height: 1176,
      bytes: 200_000,
    };

    function withEncoder(result: EncodedImage = ENCODED) {
      const encode = vi.fn(() => Promise.resolve(result));
      TestBed.configureTestingModule({
        providers: [{ provide: ImageEncoder, useValue: { encode } }],
      });
      return encode;
    }

    function imageFile(type = 'image/png', size = 1000): File {
      const file = new File(['x'], 'foto.png', { type });
      Object.defineProperty(file, 'size', { value: size });
      return file;
    }

    /** Colagem no campo; devolve se o padrão (colar texto) foi evitado. */
    function paste(root: HTMLElement, files: File[], text = ''): boolean {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files,
          items: [
            ...files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
            ...(text === '' ? [] : [{ kind: 'string', type: 'text/plain', getAsFile: () => null }]),
          ],
          getData: () => text,
        },
      });
      query(root, 'textarea').dispatchEvent(event);
      return event.defaultPrevented;
    }

    function attachButton(root: HTMLElement): HTMLButtonElement {
      return query(root, 'button[aria-label="Anexar imagem"]') as HTMLButtonElement;
    }

    function fileInput(root: HTMLElement): HTMLInputElement {
      return query(root, 'input[type="file"]') as HTMLInputElement;
    }

    function choose(root: HTMLElement, file: File): void {
      const input = fileInput(root);
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new Event('change'));
    }

    function preview(root: HTMLElement): HTMLElement | null {
      return root.querySelector('[data-testid="attachment-preview"]');
    }

    async function pickOtherModel(root: HTMLElement, update: () => Promise<void>, name: string) {
      query(root, '[role="combobox"]').click();
      await update();
      required(
        Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
          o.textContent.includes(name),
        ),
      ).click();
      await update();
    }

    it('colar uma imagem (Ctrl+V/Cmd+V) anexa sem passo extra, com prévia', async () => {
      const encode = withEncoder();
      const { root, update } = await render();
      const file = imageFile();

      expect(paste(root, [file])).toBe(true);
      await update();

      expect(encode).toHaveBeenCalledWith(file, expect.objectContaining({ maxDimension: 1568 }));
      const shown = required(preview(root));
      expect(query(shown, 'img').getAttribute('src')).toBe(ENCODED.dataUrl);
      expect(query(shown, 'img').getAttribute('alt')).toBe('Imagem anexada');
    });

    it('colar texto comum continua no caminho normal do campo', async () => {
      const encode = withEncoder();
      const { root, update } = await render();

      expect(paste(root, [], 'só texto')).toBe(false);
      await update();

      expect(encode).not.toHaveBeenCalled();
      expect(preview(root)).toBeNull();
    });

    it('botão redondo acessível abre o seletor de imagem', async () => {
      withEncoder();
      const { root } = await render();
      const button = attachButton(root);
      const click = vi.spyOn(fileInput(root), 'click').mockImplementation(() => undefined);

      // Redondo, alvo de toque de 44 px e foco visível.
      expect(button.classList).toContain('rounded-full');
      expect(button.classList).toContain('size-11');
      expect(button.classList).toContain('focus-visible:outline-2');
      expect(button.type).toBe('button');
      button.click();

      expect(click).toHaveBeenCalledOnce();
      expect(fileInput(root).accept).toBe('image/png,image/jpeg,image/webp');
      // Fora da ordem de foco e da árvore de acessibilidade: o botão é a entrada.
      expect(fileInput(root).tabIndex).toBe(-1);
      expect(fileInput(root).getAttribute('aria-hidden')).toBe('true');
    });

    it('escolher um arquivo anexa e mostra a prévia; remover tira o anexo e volta ao campo', async () => {
      withEncoder();
      const { root, update } = await render();

      choose(root, imageFile('image/webp'));
      await update();
      expect(preview(root)).not.toBeNull();
      expect(fileInput(root).value).toBe('');

      const remove = query(root, 'button[aria-label="Remover imagem"]');
      remove.click();
      await update();
      expect(preview(root)).toBeNull();
      expect(document.activeElement).toBe(query(root, 'textarea'));
    });

    it('envia texto e imagem juntos; o anexo sai do compositor no envio (#121)', async () => {
      withEncoder();
      const { api, root, update } = await render();
      let emit!: (event: StreamEvent) => void;
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        emit = onEvent;
        return new Promise(() => undefined);
      });

      paste(root, [imageFile()]);
      typeDraft(root, 'O que tem aqui?');
      await update();
      sendButton(root).click();
      await update();

      const [, request] = required(api.sendMessage.mock.calls[0]);
      expect(request).toMatchObject({
        content: 'O que tem aqui?',
        images: [{ dataUrl: ENCODED.dataUrl, width: 1568, height: 1176 }],
      });
      // A bolha do envio em andamento mostra a imagem.
      const log = query(root, '[aria-label="Mensagens"]');
      expect(log.querySelector(`img[src="${ENCODED.dataUrl}"]`)).not.toBeNull();
      expect(preview(root)).toBeNull();

      emit({ type: 'start', conversationId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' });
      await update();
      expect(preview(root)).toBeNull();
    });

    it('envia só a imagem, sem texto', async () => {
      withEncoder();
      const { api, root, update } = await render();

      expect(sendButton(root).disabled).toBe(true);
      paste(root, [imageFile()]);
      await update();
      expect(sendButton(root).disabled).toBe(false);
      sendButton(root).click();
      await update();

      expect(required(api.sendMessage.mock.calls[0])[1]).toMatchObject({ content: '' });
    });

    it('envio só de texto não leva o campo images (sem regressão)', async () => {
      withEncoder();
      const { api, root, update } = await render();

      typeDraft(root, 'Oi');
      await update();
      sendButton(root).click();
      await update();

      expect(required(api.sendMessage.mock.calls[0])[1]).not.toHaveProperty('images');
    });

    it.each([
      [imageFile('image/gif'), 'Formato não aceito. Use PNG, JPEG ou WebP.'],
      [
        imageFile('image/png', 10 * 1024 * 1024 + 1),
        'A imagem passa de 10 MB. Escolha uma imagem menor.',
      ],
    ])('arquivo inválido explica o motivo em pt-BR e não anexa', async (file, message) => {
      withEncoder();
      const { root, update } = await render();

      choose(root, file);
      await update();

      const error = query(root, '[data-testid="attachment-error"]');
      expect(error.textContent.trim()).toBe(message);
      expect(error.getAttribute('role')).toBe('alert');
      expect(preview(root)).toBeNull();
    });

    it('imagem que não cabe em 700 KB mesmo reduzida é recusada', async () => {
      withEncoder({ ...ENCODED, bytes: 700 * 1024 + 1 });
      const { root, update } = await render();

      paste(root, [imageFile()]);
      await update();

      expect(query(root, '[data-testid="attachment-error"]').textContent.trim()).toBe(
        'A imagem passa de 700 KB mesmo reduzida. Use uma imagem menor.',
      );
    });

    it('modelo sem visão: o botão avisa em vez de abrir o seletor', async () => {
      withEncoder();
      const { root, update } = await render();
      await pickOtherModel(root, update, 'GPT');
      const click = vi.spyOn(fileInput(root), 'click').mockImplementation(() => undefined);

      expect(attachButton(root).getAttribute('aria-disabled')).toBe('true');
      attachButton(root).click();
      await update();

      expect(click).not.toHaveBeenCalled();
      expect(query(root, '[data-testid="attachment-error"]').textContent.trim()).toBe(
        'O modelo escolhido não aceita imagens. Escolha um modelo com visão.',
      );
    });

    it('trocar para modelo sem visão com imagem anexada avisa e bloqueia o envio', async () => {
      withEncoder();
      const { root, update } = await render();
      paste(root, [imageFile()]);
      await update();

      await pickOtherModel(root, update, 'GPT');

      expect(query(root, '[data-testid="attachment-unsupported"]').textContent.trim()).toBe(
        'O modelo escolhido não aceita imagens. Escolha um modelo com visão ou remova a imagem.',
      );
      expect(sendButton(root).disabled).toBe(true);
    });

    it('no histórico, a mensagem com imagem mostra a miniatura do anexo', async () => {
      withEncoder();
      const { data, root, update } = await render();
      data.attachments.set('att1', 'data:image/png;base64,iVBO');
      data.conversations$.next([{ id: 'c1', title: 'Foto', updatedAt: null }]);
      await update();
      buttonByText(root, 'Foto').click();
      await update();

      required(data.messages$.get('c1')).next([
        {
          id: 'u1',
          role: 'user',
          content: '',
          status: 'complete',
          attachments: [{ id: 'att1', width: 640, height: 480 }],
        },
      ]);
      await update();

      expect(data.attachment).toHaveBeenCalledWith('c1', 'att1');
      const log = query(root, '[aria-label="Mensagens"]');
      expect(query(log, 'img').getAttribute('src')).toBe('data:image/png;base64,iVBO');
    });

    describe('aviso de conversa longa: só a imagem atual conta os 3.000 tokens (#105)', () => {
      /** Conversa aberta com o histórico dado e o modelo com visão no contexto dado. */
      async function withHistory(contextTokens: number, contents: string[]) {
        withEncoder();
        const rendered = await render((api) => {
          api.catalog.mockResolvedValue({
            ...CATALOG,
            models: CATALOG.models.map((m) => (m.id === 'm1' ? { ...m, contextTokens } : m)),
          });
        });
        rendered.data.conversations$.next([{ id: 'c1', title: 'Foto', updatedAt: null }]);
        await rendered.update();
        buttonByText(rendered.root, 'Foto').click();
        await rendered.update();
        required(rendered.data.messages$.get('c1')).next(
          contents.map((content, i) => ({
            id: `u${String(i)}`,
            role: 'user',
            content,
            status: 'complete',
            attachments: [{ id: `att${String(i)}`, width: 640, height: 480 }],
          })),
        );
        await rendered.update();
        return rendered;
      }

      function warning(root: HTMLElement): HTMLElement | null {
        return root.querySelector('[data-testid="long-conversation"]');
      }

      it.each([1, 2])(
        'no Free (4.000 tokens), %i imagem(ns) no histórico não mostram o aviso',
        async (count) => {
          const { root } = await withHistory(4000, Array<string>(count).fill('Veja'));

          expect(root.querySelectorAll('[aria-label="Mensagens"] article')).toHaveLength(count);
          expect(warning(root)).toBeNull();
        },
      );

      it('o marcador [imagem] do histórico conta como texto', async () => {
        // Contexto 100, aviso em 50: 135 caracteres dão 49 tokens; com o
        // marcador "\n[imagem]", 52.
        const { data, root, update } = await withHistory(100, ['a'.repeat(135)]);
        expect(warning(root)).not.toBeNull();

        required(data.messages$.get('c1')).next([
          { id: 'u0', role: 'user', content: 'a'.repeat(135), status: 'complete' },
        ]);
        await update();
        expect(warning(root)).toBeNull();
      });

      it('a imagem anexada à mensagem atual conta os 3.000 tokens, até ser removida', async () => {
        const { root, update } = await withHistory(4000, ['Veja']);

        paste(root, [imageFile()]);
        await update();
        expect(preview(root)).not.toBeNull();
        expect(warning(root)).not.toBeNull();

        query(root, 'button[aria-label="Remover imagem"]').click();
        await update();
        expect(warning(root)).toBeNull();
      });
    });

    describe('corrida de anexos assíncronos', () => {
      /** Encoder em que o teste decide quando cada imagem termina. */
      function slowEncoder() {
        const pending: { resolve: (r: EncodedImage) => void; reject: (e: Error) => void }[] = [];
        const encode = vi.fn(
          () =>
            new Promise<EncodedImage>((resolve, reject) => {
              pending.push({ resolve, reject });
            }),
        );
        TestBed.configureTestingModule({
          providers: [{ provide: ImageEncoder, useValue: { encode } }],
        });
        return pending;
      }

      const FIRST = { ...ENCODED, dataUrl: 'data:image/jpeg;base64,AAAA' };
      const SECOND = { ...ENCODED, dataUrl: 'data:image/jpeg;base64,BBBB' };

      it('a imagem mais nova vence, mesmo que a anterior termine depois', async () => {
        const pending = slowEncoder();
        const { root, update } = await render();

        paste(root, [imageFile()]);
        paste(root, [imageFile()]);
        required(pending[1]).resolve(SECOND);
        await update();
        required(pending[0]).resolve(FIRST);
        await update();

        expect(query(required(preview(root)), 'img').getAttribute('src')).toBe(SECOND.dataUrl);
        expect(attachButton(root).disabled).toBe(false);
      });

      it.each(['Novo chat', 'Foto'])(
        'abrir "%s" cancela o anexo em andamento (sem prévia nem erro depois)',
        async (target) => {
          const pending = slowEncoder();
          const { data, root, update } = await render();
          data.conversations$.next([{ id: 'c1', title: 'Foto', updatedAt: null }]);
          await update();

          paste(root, [imageFile()]);
          await update();
          expect(attachButton(root).disabled).toBe(true);
          buttonByText(root, target).click();
          await update();
          expect(attachButton(root).disabled).toBe(false);
          required(pending[0]).resolve(FIRST);
          await update();

          expect(preview(root)).toBeNull();
        },
      );

      it('remover a imagem cancela a que estava sendo preparada', async () => {
        const pending = slowEncoder();
        const { root, update } = await render();
        paste(root, [imageFile()]);
        required(pending[0]).resolve(FIRST);
        await update();

        paste(root, [imageFile()]);
        query(root, 'button[aria-label="Remover imagem"]').click();
        await update();
        required(pending[1]).resolve(SECOND);
        await update();

        expect(preview(root)).toBeNull();
      });

      it('erro de um anexo cancelado não aparece', async () => {
        const pending = slowEncoder();
        const { root, update } = await render();

        paste(root, [imageFile()]);
        buttonByText(root, 'Novo chat').click();
        await update();
        required(pending[0]).reject(new Error('falhou'));
        await update();

        expect(root.querySelector('[data-testid="attachment-error"]')).toBeNull();
      });

      it('um anexo colado durante o envio fica para a próxima mensagem (#121)', async () => {
        const pending = slowEncoder();
        const { api, root, update } = await render();
        let emit!: (event: StreamEvent) => void;
        api.sendMessage.mockImplementation((_id, _request, onEvent) => {
          emit = onEvent;
          return new Promise(() => undefined);
        });
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();

        paste(root, [imageFile()]);
        emit({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u1',
          assistantMessageId: 'a1',
        });
        await update();
        required(pending[0]).resolve(FIRST);
        await update();

        expect(query(required(preview(root)), 'img').getAttribute('src')).toBe(FIRST.dataUrl);
      });
    });

    describe('aviso e contagem com troca de modelo', () => {
      it('trocar para um modelo com visão limpa o aviso de modelo sem visão', async () => {
        withEncoder();
        const { root, update } = await render();
        await pickOtherModel(root, update, 'GPT');
        attachButton(root).click();
        await update();
        expect(root.querySelector('[data-testid="attachment-error"]')).not.toBeNull();

        await pickOtherModel(root, update, 'Claude');

        expect(root.querySelector('[data-testid="attachment-error"]')).toBeNull();
      });

      it.each(['Novo chat', 'Foto'])('abrir "%s" limpa o erro do anexo', async (target) => {
        withEncoder();
        const { data, root, update } = await render();
        data.conversations$.next([{ id: 'c1', title: 'Foto', updatedAt: null }]);
        await update();
        choose(root, imageFile('image/gif'));
        await update();
        expect(root.querySelector('[data-testid="attachment-error"]')).not.toBeNull();

        buttonByText(root, target).click();
        await update();

        expect(root.querySelector('[data-testid="attachment-error"]')).toBeNull();
      });

      it('com modelo sem visão, as imagens do histórico não contam na conversa longa', async () => {
        withEncoder();
        const { data, root, update } = await render();
        await pickOtherModel(root, update, 'GPT');
        data.conversations$.next([{ id: 'c1', title: 'Foto', updatedAt: null }]);
        await update();
        buttonByText(root, 'Foto').click();
        await update();
        // GPT: 8.000 tokens de contexto; duas imagens somariam 6.000 (≥ 50%),
        // mas o modelo sem visão recebe só o marcador.
        required(data.messages$.get('c1')).next([
          {
            id: 'u1',
            role: 'user',
            content: 'Veja',
            status: 'complete',
            attachments: [
              { id: 'a1', width: 10, height: 10 },
              { id: 'a2', width: 10, height: 10 },
            ],
          },
        ]);
        await update();

        expect(root.querySelector('[data-testid="long-conversation"]')).toBeNull();
      });
    });
  });

  describe('compositor limpo no envio, restaurado em erro antes do start (#121)', () => {
    const IMAGE: EncodedImage = {
      dataUrl: 'data:image/jpeg;base64,/9j/',
      mimeType: 'image/jpeg',
      width: 1568,
      height: 1176,
      bytes: 200_000,
    };
    const OTHER_IMAGE: EncodedImage = { ...IMAGE, dataUrl: 'data:image/jpeg;base64,BBBB' };

    /** Encoder que devolve as imagens dadas, uma por anexo. */
    function withEncoder(...images: EncodedImage[]) {
      const queue = images.length === 0 ? [IMAGE] : [...images];
      TestBed.configureTestingModule({
        providers: [
          {
            provide: ImageEncoder,
            useValue: { encode: vi.fn(() => Promise.resolve(queue.shift() ?? IMAGE)) },
          },
        ],
      });
    }

    function pasteFile(root: HTMLElement, type = 'image/png'): void {
      const file = new File(['x'], 'foto.png', { type });
      Object.defineProperty(file, 'size', { value: 1000 });
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [file],
          items: [{ kind: 'file', type, getAsFile: () => file }],
          getData: () => '',
        },
      });
      query(root, 'textarea').dispatchEvent(event);
    }

    function preview(root: HTMLElement): HTMLElement | null {
      return root.querySelector('[data-testid="attachment-preview"]');
    }

    function box(root: HTMLElement): HTMLTextAreaElement {
      return query(root, 'textarea') as HTMLTextAreaElement;
    }

    function errorText(root: HTMLElement): string {
      return query(root, '[data-testid="chat-error"]').textContent.replace(/\s+/g, ' ');
    }

    /** Envio que o teste conduz: eventos, falha, fim e o sinal do Parar. */
    function controlledSend(api: ReturnType<typeof fakeApi>) {
      const ctl: {
        emit: (event: StreamEvent) => void;
        fail: (error: Error) => void;
        finish: () => void;
      } = { emit: () => undefined, fail: () => undefined, finish: () => undefined };
      api.sendMessage.mockImplementation((_id, _request, onEvent, signal) => {
        ctl.emit = onEvent;
        return new Promise((resolve, reject) => {
          ctl.fail = reject;
          ctl.finish = resolve;
          // Como o `ChatApi`: o Parar termina o envio sem erro.
          signal.addEventListener('abort', () => {
            resolve();
          });
        });
      });
      return ctl;
    }

    const START: StreamEvent = {
      type: 'start',
      conversationId: 'c1',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
    };

    describe('(a) limpa na hora', () => {
      it('clique em Enviar limpa campo e anexo antes de qualquer evento do servidor', async () => {
        withEncoder();
        const { api, root, update } = await render();
        controlledSend(api);
        pasteFile(root);
        typeDraft(root, 'O que tem aqui?');
        await update();

        sendButton(root).click();
        // Síncrono: antes do primeiro await do envio.
        expect(box(root).value).toBe('');
        await update();

        expect(box(root).value).toBe('');
        expect(preview(root)).toBeNull();
        // A bolha do envio em andamento continua mostrando o que saiu.
        const log = query(root, '[aria-label="Mensagens"]');
        expect(log.textContent).toContain('O que tem aqui?');
        expect(log.querySelector(`img[src="${IMAGE.dataUrl}"]`)).not.toBeNull();
      });

      it('Enter também limpa na hora', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Oi');
        await update();

        pressKey(root, { key: 'Enter' });
        expect(box(root).value).toBe('');
      });

      it('o campo segue editável durante o envio, e Enter nele não envia nem dá erro', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();

        expect(box(root).disabled).toBe(false);
        expect(box(root).readOnly).toBe(false);
        typeDraft(root, 'Próxima');
        await update();
        pressKey(root, { key: 'Enter' });
        await update();

        expect(api.sendMessage).toHaveBeenCalledTimes(1);
        expect(box(root).value).toBe('Próxima');
        expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
      });
    });

    describe('(b) erro antes do start restaura', () => {
      it.each([
        ['429', new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429)],
        ['402', new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402)],
        [
          'rede',
          new ApiRequestError('NETWORK_ERROR', 'Sem conexão com o servidor. Tente de novo.', 0),
        ],
        [
          'MODEL_NOT_IN_PLAN',
          new ApiRequestError('MODEL_NOT_IN_PLAN', 'Modelo fora do plano.', 403),
        ],
      ])('%s: texto e anexo voltam, com foco e cursor no fim', async (_name, error) => {
        withEncoder();
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        pasteFile(root);
        typeDraft(root, 'Minha pergunta\ncom duas linhas');
        await update();
        sendButton(root).click();
        await update();

        ctl.fail(error);
        await update();

        expect(box(root).value).toBe('Minha pergunta\ncom duas linhas');
        expect(query(required(preview(root)), 'img').getAttribute('src')).toBe(IMAGE.dataUrl);
        expect(query(root, 'button[aria-label="Remover imagem"]')).toBeTruthy();
        expect(errorText(root)).toContain('Sua mensagem voltou para o campo.');
        expect(document.activeElement).toBe(box(root));
        expect(box(root).selectionStart).toBe(box(root).value.length);
        expect(box(root).selectionEnd).toBe(box(root).value.length);
        // A bolha do envio some: a mensagem está de novo no campo, não no log.
        const log = query(root, '[aria-label="Mensagens"]');
        expect(log.querySelector('article')).toBeNull();
        expect(sendButton(root).disabled).toBe(false);
      });

      it('restaura o texto como foi digitado, com os espaços das pontas', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, '  Oi  ');
        await update();
        sendButton(root).click();
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();

        expect(box(root).value).toBe('  Oi  ');
      });

      it('a imagem restaurada segue bloqueada se o modelo escolhido não tem visão', async () => {
        withEncoder();
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        pasteFile(root);
        await update();
        sendButton(root).click();
        await update();
        // Durante o envio, o usuário troca para um modelo sem visão.
        query(root, '[role="combobox"]').click();
        await update();
        required(
          Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
            o.textContent.includes('GPT'),
          ),
        ).click();
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();

        expect(preview(root)).not.toBeNull();
        expect(root.querySelector('[data-testid="attachment-unsupported"]')).not.toBeNull();
        expect(sendButton(root).disabled).toBe(true);
      });

      it('não apaga o erro de um anexo tentado durante o envio', async () => {
        withEncoder();
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();
        pasteFile(root, 'image/gif');
        await update();
        const message = query(root, '[data-testid="attachment-error"]').textContent.trim();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();

        expect(box(root).value).toBe('Oi');
        expect(query(root, '[data-testid="attachment-error"]').textContent.trim()).toBe(message);
      });
    });

    describe('(c) erro depois do start nunca restaura', () => {
      it('erro no stream deixa o campo como está', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();

        ctl.emit(START);
        ctl.emit({ type: 'error', code: 'MODEL_UNAVAILABLE', message: 'x' });
        ctl.finish();
        await update();

        expect(box(root).value).toBe('');
        expect(errorText(root)).not.toContain('voltou para o campo');
      });

      it('falha de rede depois do start não restaura e não apaga o que foi digitado', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();
        ctl.emit(START);
        await update();
        typeDraft(root, 'Próxima pergunta');
        await update();

        ctl.fail(new ApiRequestError('NETWORK_ERROR', 'Sem conexão.', 0));
        await update();

        expect(box(root).value).toBe('Próxima pergunta');
        expect(errorText(root)).not.toContain('voltou para o campo');
        expect(errorText(root)).not.toContain('não voltou ao campo');
      });

      it('o start não apaga o texto nem a imagem do próximo envio', async () => {
        withEncoder();
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();
        typeDraft(root, 'Rascunho');
        pasteFile(root);
        await update();

        ctl.emit(START);
        await update();

        expect(box(root).value).toBe('Rascunho');
        expect(preview(root)).not.toBeNull();
      });
    });

    describe('(d) não sobrescreve o que é novo', () => {
      it('texto novo na mesma conversa fica, e o alerta avisa e mostra a mensagem anterior', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Primeira');
        await update();
        sendButton(root).click();
        await update();
        typeDraft(root, 'Segunda');
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429));
        await update();

        expect(box(root).value).toBe('Segunda');
        const text = errorText(root);
        expect(text).toContain('Muitas tentativas em pouco tempo.');
        expect(text).toContain(
          'Sua mensagem anterior não voltou ao campo porque você já escreveu outra.',
        );
        expect(text).not.toContain('Sua mensagem voltou para o campo.');
        expect(query(root, '[data-testid="unsent-text"]').textContent).toContain('Primeira');
      });

      it('imagem nova fica, sem a anterior por cima', async () => {
        withEncoder(IMAGE, OTHER_IMAGE);
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        pasteFile(root);
        typeDraft(root, 'Primeira');
        await update();
        sendButton(root).click();
        await update();
        pasteFile(root);
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();

        expect(box(root).value).toBe('');
        expect(query(required(preview(root)), 'img').getAttribute('src')).toBe(OTHER_IMAGE.dataUrl);
        const text = errorText(root);
        expect(text).toContain('não voltou ao campo porque você já anexou outra imagem.');
        expect(text).not.toContain('Sua mensagem voltou para o campo.');
      });

      it('em outra conversa, não restaura nem diz que voltou', async () => {
        const { api, fixture, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Primeira');
        await update();
        sendButton(root).click();
        await update();
        // A navegação fica bloqueada durante o envio; o teste troca direto.
        const page = fixture.componentInstance as unknown as {
          activeId: { set: (id: string | null) => void };
        };
        page.activeId.set('outra');
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();

        expect(box(root).value).toBe('');
        expect(errorText(root)).not.toContain('voltou para o campo');
      });
    });

    describe('(e) Parar', () => {
      it('antes do start, restaura e avisa que a mensagem voltou', async () => {
        withEncoder();
        const { api, root, update } = await render();
        controlledSend(api);
        pasteFile(root);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();

        buttonByText(root, 'Parar').click();
        await update();

        expect(box(root).value).toBe('Oi');
        expect(preview(root)).not.toBeNull();
        expect(document.activeElement).toBe(box(root));
        expect(query(root, '[data-testid="chat-notice"]').textContent).toContain(
          'Sua mensagem voltou para o campo.',
        );
        expect(query(root, '[aria-label="Mensagens"]').querySelector('article')).toBeNull();
      });

      it('antes do start, com texto novo, mantém o novo e avisa', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Primeira');
        await update();
        sendButton(root).click();
        await update();
        typeDraft(root, 'Segunda');
        await update();

        buttonByText(root, 'Parar').click();
        await update();

        expect(box(root).value).toBe('Segunda');
        expect(query(root, '[data-testid="chat-notice"]').textContent).toContain(
          'não voltou ao campo porque você já escreveu outra.',
        );
        expect(query(root, '[data-testid="unsent-text"]').textContent).toContain('Primeira');
      });

      it('antes do start, com o foco no Parar (que some), o foco volta ao campo', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();

        const stop = buttonByText(root, 'Parar');
        // No navegador, o clique foca o botão; o jsdom não faz isso sozinho.
        stop.focus();
        stop.click();
        await update();

        expect(document.activeElement).toBe(box(root));
      });

      it('depois do start, não restaura', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();
        ctl.emit(START);
        await update();

        buttonByText(root, 'Parar').click();
        await update();

        expect(box(root).value).toBe('');
        expect(root.textContent).not.toContain('voltou para o campo');
      });
    });

    describe('(f) altura do campo', () => {
      it('volta ao mínimo na hora do envio e à altura do texto na restauração', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        const field = box(root);
        // O jsdom não calcula layout: a altura do conteúdo segue o valor.
        Object.defineProperty(field, 'scrollHeight', {
          configurable: true,
          get: () => (field.value === '' ? 48 : 120),
        });
        typeDraft(root, 'Linha 1\nLinha 2\nLinha 3\nLinha 4');
        await update();
        expect(field.style.height).toBe('120px');

        sendButton(root).click();
        // Antes do próximo quadro: sem campo vazio com a altura antiga.
        expect(field.style.height).toBe('48px');
        await update();

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();
        expect(field.style.height).toBe('120px');
      });
    });

    describe('(g) foco', () => {
      it.each([
        ['renomeando uma conversa', 'rename'],
        ['no seletor de modelos', 'combobox'],
      ])('a restauração não tira o foco de quem já saiu do campo (%s)', async (_name, target) => {
        const { api, data, root, update } = await render();
        data.conversations$.next([{ id: 'c1', title: 'Viagem', updatedAt: null }]);
        await update();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        sendButton(root).click();
        await update();
        let elsewhere: HTMLElement;
        if (target === 'rename') {
          query(root, 'button[aria-label="Renomear Viagem"]').click();
          await update();
          elsewhere = query(root, 'aside input');
        } else {
          elsewhere = query(root, '[role="combobox"]');
        }
        elsewhere.focus();
        expect(document.activeElement).toBe(elsewhere);

        ctl.fail(new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429));
        await update();

        // O texto volta, mas o foco fica onde o usuário está.
        expect(box(root).value).toBe('Oi');
        expect(document.activeElement).toBe(elsewhere);
      });

      it('clique em Enviar devolve o foco ao campo', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        const button = sendButton(root);
        button.focus();

        button.click();
        await update();

        expect(document.activeElement).toBe(box(root));
      });

      it('Enter mantém o foco no campo', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Oi');
        box(root).focus();
        await update();

        pressKey(root, { key: 'Enter' });
        await update();

        expect(document.activeElement).toBe(box(root));
      });
    });

    describe('(h) chave de idempotência por envio (#123)', () => {
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

      function sent(api: ReturnType<typeof fakeApi>, index: number) {
        const [conversationId, request] = required(api.sendMessage.mock.calls[index]);
        return { conversationId, ...request };
      }

      /** Envia o que está no compositor. */
      async function sendNow(root: HTMLElement, update: () => Promise<void>) {
        sendButton(root).click();
        await update();
      }

      const RATE_LIMITED = new ApiRequestError('RATE_LIMITED', 'Muitas tentativas.', 429);

      it('cada envio leva uma chave UUID separada do requestId, e o envio aceito renova a chave', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        ctl.emit(START);
        ctl.emit({ type: 'done', emptyResponse: false });
        ctl.finish();
        await update();
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);

        const [first, second] = [sent(api, 0), sent(api, 1)];
        expect(first.idempotencyKey).toMatch(UUID);
        expect(first.idempotencyKey).not.toBe(first.requestId);
        expect(second.idempotencyKey).toMatch(UUID);
        expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
      });

      it('reenviar sem editar o rascunho restaurado repete a chave, com requestId novo', async () => {
        withEncoder();
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        pasteFile(root);
        typeDraft(root, 'Minha pergunta');
        await update();
        await sendNow(root, update);
        ctl.fail(RATE_LIMITED);
        await update();

        await sendNow(root, update);

        const [first, retry] = [sent(api, 0), sent(api, 1)];
        expect(retry).toMatchObject({
          content: 'Minha pergunta',
          images: [{ dataUrl: IMAGE.dataUrl, width: IMAGE.width, height: IMAGE.height }],
        });
        expect(retry.idempotencyKey).toBe(first.idempotencyKey);
        expect(retry.requestId).not.toBe(first.requestId);
      });

      it('a chave segue a mesma em falhas seguidas antes do start, até uma edição', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        ctl.fail(RATE_LIMITED);
        await update();
        await sendNow(root, update);
        ctl.fail(RATE_LIMITED);
        await update();

        await sendNow(root, update);

        expect(sent(api, 2).idempotencyKey).toBe(sent(api, 0).idempotencyKey);
      });

      it('Parar antes do start e reenviar repete a chave', async () => {
        const { api, root, update } = await render();
        controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        buttonByText(root, 'Parar').click();
        await update();

        await sendNow(root, update);

        expect(sent(api, 1).idempotencyKey).toBe(sent(api, 0).idempotencyKey);
      });

      it.each([
        ['texto alterado', 'Oi, tudo bem?'],
        ['texto editado e desfeito', 'Oi'],
      ])('editar o rascunho restaurado gera chave nova (%s)', async (_name, finalText) => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        ctl.fail(RATE_LIMITED);
        await update();

        typeDraft(root, 'Oi, tudo bem?');
        await update();
        typeDraft(root, finalText);
        await update();
        await sendNow(root, update);

        expect(sent(api, 1).idempotencyKey).toMatch(UUID);
        expect(sent(api, 1).idempotencyKey).not.toBe(sent(api, 0).idempotencyKey);
      });

      it.each([
        ['removido', 'remove'],
        ['trocado', 'replace'],
      ])('anexo restaurado %s gera chave nova', async (_name, action) => {
        withEncoder(IMAGE, OTHER_IMAGE);
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        pasteFile(root);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        ctl.fail(RATE_LIMITED);
        await update();

        if (action === 'remove') {
          query(root, 'button[aria-label="Remover imagem"]').click();
        } else {
          pasteFile(root);
        }
        await update();
        await update();
        await sendNow(root, update);

        expect(sent(api, 1).idempotencyKey).not.toBe(sent(api, 0).idempotencyKey);
      });

      it('trocar de conversa gera chave nova para o mesmo texto', async () => {
        const { api, data, root, update } = await render();
        data.conversations$.next([{ id: 'c1', title: 'Viagem', updatedAt: null }]);
        await update();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        ctl.fail(RATE_LIMITED);
        await update();

        buttonByText(root, 'Viagem').click();
        await update();
        await sendNow(root, update);

        expect(sent(api, 1)).toMatchObject({ conversationId: 'c1', content: 'Oi' });
        expect(sent(api, 1).idempotencyKey).not.toBe(sent(api, 0).idempotencyKey);
      });

      it('rascunho que não voltou ao campo (havia texto novo) não herda a chave', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Primeira');
        await update();
        await sendNow(root, update);
        typeDraft(root, 'Primeira');
        await update();
        ctl.fail(RATE_LIMITED);
        await update();

        await sendNow(root, update);

        expect(sent(api, 1).idempotencyKey).not.toBe(sent(api, 0).idempotencyKey);
      });

      it('mensagem já gravada (409): abre a conversa, não devolve o texto ao campo e libera o envio', async () => {
        const { api, data, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        ctl.fail(new ApiRequestError('NETWORK_ERROR', 'Sem conexão.', 0));
        await update();
        await sendNow(root, update);

        ctl.fail(
          new ApiRequestError('MESSAGE_ALREADY_SENT', 'Esta mensagem já tinha sido enviada.', 409, {
            conversationId: 'c9',
          }),
        );
        await update();

        expect(data.messages).toHaveBeenCalledWith('c9');
        expect(box(root).value).toBe('');
        expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
        expect(query(root, '[data-testid="chat-notice"]').textContent.trim()).toBe(
          'Sua mensagem já tinha sido enviada e está nesta conversa.',
        );
        expect(query(root, '[aria-label="Mensagens"]').querySelector('article')).toBeNull();
        typeDraft(root, 'Próxima');
        await update();
        expect(sendButton(root).disabled).toBe(false);
        await sendNow(root, update);
        expect(sent(api, 2).conversationId).toBe('c9');
        expect(sent(api, 2).idempotencyKey).not.toBe(sent(api, 0).idempotencyKey);
      });

      it.each([
        ['chat novo', null],
        ['conversa existente', 'c1'],
      ])(
        'mensagem já gravada (409), %s: troca para a conversa devolvida junto com o aviso',
        async (_name, origin) => {
          const { api, data, fixture, root, update } = await render();
          const page = fixture.componentInstance as unknown as {
            activeId: { set: (id: string | null) => void; (): string | null };
          };
          page.activeId.set(origin);
          await update();
          const ctl = controlledSend(api);
          typeDraft(root, 'Oi');
          await update();
          await sendNow(root, update);

          ctl.fail(
            new ApiRequestError('MESSAGE_ALREADY_SENT', 'Já enviada.', 409, {
              conversationId: origin ?? 'c9',
            }),
          );
          await update();

          expect(page.activeId()).toBe(origin ?? 'c9');
          expect(data.messages).toHaveBeenCalledWith(origin ?? 'c9');
          expect(query(root, '[data-testid="chat-notice"]').textContent.trim()).toBe(
            'Sua mensagem já tinha sido enviada e está nesta conversa.',
          );
        },
      );

      it('mensagem já gravada (409) com outra conversa aberta: não troca nem mostra o aviso', async () => {
        const { api, fixture, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);
        // A navegação fica bloqueada durante o envio; o teste troca direto.
        const page = fixture.componentInstance as unknown as {
          activeId: { set: (id: string | null) => void; (): string | null };
        };
        page.activeId.set('outra');
        await update();

        ctl.fail(
          new ApiRequestError('MESSAGE_ALREADY_SENT', 'Já enviada.', 409, {
            conversationId: 'c9',
          }),
        );
        await update();

        expect(page.activeId()).toBe('outra');
        expect(root.querySelector('[data-testid="chat-notice"]')).toBeNull();
        expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
        expect(sendButton(root)).toBeTruthy();
      });

      it('409 sem a conversa no corpo vira erro comum e devolve o texto', async () => {
        const { api, root, update } = await render();
        const ctl = controlledSend(api);
        typeDraft(root, 'Oi');
        await update();
        await sendNow(root, update);

        ctl.fail(new ApiRequestError('MESSAGE_ALREADY_SENT', 'Já enviada.', 409));
        await update();

        expect(errorText(root)).toContain('Sua mensagem voltou para o campo.');
        expect(box(root).value).toBe('Oi');
      });
    });
  });
});

describe('ChatPage: gerar imagem (#126)', () => {
  /** Plus/Pro: até 2,5 pts por imagem, sem grátis do dia. */
  const PAID: ImageGeneration = {
    indicativeMicropoints: 1_500_000,
    worstCaseMicropoints: 2_500_000,
    dailyFree: null,
  };
  /** Free com as 5 imagens grátis do dia (#151). */
  const FREE: ImageGeneration = { ...PAID, dailyFree: { remaining: 5, limit: 5 } };
  /** Free com as grátis do dia esgotadas. */
  const FREE_USED: ImageGeneration = { ...PAID, dailyFree: { remaining: 0, limit: 5 } };

  async function renderImage(
    imageGeneration: ImageGeneration | null,
    { planId = 'plus', balance = 10_000_000 }: { planId?: 'free' | 'plus'; balance?: number } = {},
    setup: (api: ReturnType<typeof fakeApi>) => void = () => undefined,
  ) {
    const page = await render((api) => {
      api.catalog.mockResolvedValue({ ...CATALOG, planId, imageGeneration });
      setup(api);
    });
    page.data.balance$.next(balance);
    await page.update();
    return page;
  }

  function toggle(root: HTMLElement): HTMLButtonElement {
    return query(root, 'button[data-testid="image-mode"]') as HTMLButtonElement;
  }

  function text(element: Element): string {
    return element.textContent.replace(/\s+/g, ' ').trim();
  }

  async function openWithImage(
    page: Awaited<ReturnType<typeof renderImage>>,
    id = 'c1',
  ): Promise<void> {
    page.data.conversations$.next([{ id, title: 'Gato', updatedAt: null }]);
    await page.update();
    buttonByText(page.root, 'Gato').click();
    await page.update();
    required(page.data.messages$.get(id)).next([
      { id: 'u1', role: 'user', content: 'Um gato', status: 'complete' },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        status: 'complete',
        attachments: [{ id: 'g1', width: 1024, height: 1024, generated: true }],
      },
    ]);
    await page.update();
  }

  it('sem modelo de imagem no catálogo, não mostra o botão', async () => {
    const { root } = await renderImage(null);
    expect(root.querySelector('[data-testid="image-mode"]')).toBeNull();
  });

  it('liga o modo: aria-pressed, chip com ✕ de 44 px, descrição no campo e sem o modelo de texto', async () => {
    const { root, update } = await renderImage(PAID);
    const button = toggle(root);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('aria-label')).toBe('Gerar imagem');
    expect(root.querySelector('app-model-picker')).not.toBeNull();

    button.click();
    await update();

    expect(toggle(root).getAttribute('aria-pressed')).toBe('true');
    const chip = query(root, '[data-testid="image-chip"]');
    expect(text(chip)).toContain('Gerar imagem');
    const off = query(chip, 'button[aria-label="Sair de Gerar imagem"]');
    expect(off.className).toMatch(/size-11|before:-inset/);
    expect((query(root, 'textarea') as HTMLTextAreaElement).placeholder).toBe('Descreva a imagem');
    expect(root.querySelector('app-model-picker')).toBeNull();
    expect(root.querySelector('[data-testid="indicative-cost"]')).toBeNull();
    expect(text(query(root, '[data-testid="image-cost"]'))).toBe(
      'até ~2,5 pts por imagem · saldo 10 pts',
    );

    off.click();
    await update();
    expect(toggle(root).getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('[data-testid="image-chip"]')).toBeNull();
    expect(document.activeElement).toBe(query(root, 'textarea'));
  });

  it('Free com as 5 grátis do dia: rótulo e custo mostram quantas restam e não usa os pontos', async () => {
    const { root, update } = await renderImage(FREE, { planId: 'free', balance: 0 });
    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (5 grátis hoje)');
    expect(toggle(root).title).toBe('Gerar imagem (5 grátis hoje)');

    toggle(root).click();
    await update();

    const cost = text(query(root, '[data-testid="image-cost"]'));
    expect(cost).toBe('5 imagens grátis hoje. Não usa os pontos das suas conversas.');
    expect(toggle(root).getAttribute('aria-disabled')).toBeNull();
  });

  it('Free com 1 grátis restante: singular no rótulo e no custo', async () => {
    const { root, update } = await renderImage(
      { ...PAID, dailyFree: { remaining: 1, limit: 5 } },
      { planId: 'free', balance: 0 },
    );
    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (1 grátis hoje)');

    toggle(root).click();
    await update();

    expect(text(query(root, '[data-testid="image-cost"]'))).toBe(
      '1 imagem grátis hoje. Não usa os pontos das suas conversas.',
    );
  });

  it('Plus: só o custo, sem contagem de grátis', async () => {
    const { root, update } = await renderImage(PAID);
    toggle(root).click();
    await update();

    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem');
    expect(root.textContent).not.toContain('grátis');
  });

  it('envia a descrição para gerar, desliga o modo e mostra o espaço da imagem até ela chegar', async () => {
    let emit: (event: StreamEvent) => void = () => undefined;
    let finish: () => void = () => undefined;
    const { root, update, api, data } = await renderImage(PAID, {}, (fake) => {
      fake.generateImage.mockImplementation((_id, _request, onEvent) => {
        emit = onEvent;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      });
    });
    toggle(root).click();
    await update();
    typeDraft(root, '  Um gato laranja  ');
    await update();

    sendButton(root).click();
    await update();

    expect(api.sendMessage).not.toHaveBeenCalled();
    const [conversationId, request] = required(api.generateImage.mock.calls[0]);
    expect(conversationId).toBeNull();
    expect(request.prompt).toBe('Um gato laranja');
    expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(toggle(root).getAttribute('aria-pressed')).toBe('false');
    const placeholder = query(root, '[data-testid="image-placeholder"]');
    expect(placeholder.className).toContain('aspect-square');
    expect(placeholder.className).toContain('animate-pulse');
    expect(placeholder.className).toContain('motion-reduce:animate-none');
    expect(text(placeholder)).toContain('Gerando imagem…');
    expect(text(placeholder)).toContain('Pode levar alguns segundos');
    expect(text(query(root, '[data-testid="image-announcer"]'))).toBe('Gerando imagem');

    emit({ type: 'start', conversationId: 'c9', userMessageId: 'u9', assistantMessageId: 'a9' });
    emit({
      type: 'done',
      emptyResponse: false,
      image: { attachmentId: 'g9', dailyFree: false },
    });
    finish();
    await update();
    expect(text(query(root, '[data-testid="image-announcer"]'))).toBe('Imagem gerada');
    // Sem salto: o espaço fica até a mensagem gravada chegar do Firestore.
    expect(root.querySelector('[data-testid="image-placeholder"]')).not.toBeNull();

    required(data.messages$.get('c9')).next([
      { id: 'u9', role: 'user', content: 'Um gato laranja', status: 'complete' },
      {
        id: 'a9',
        role: 'assistant',
        content: '',
        status: 'complete',
        attachments: [{ id: 'g9', width: 1024, height: 1024, generated: true }],
      },
    ]);
    await update();
    expect(root.querySelector('[data-testid="image-placeholder"]')).toBeNull();
  });

  it('depois de 30 s gerando, avisa "Ainda gerando…"', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const page = await (async () => {
        const pending = renderImage(PAID, {}, (fake) => {
          fake.generateImage.mockImplementation(() => new Promise<void>(() => undefined));
        });
        await vi.advanceTimersByTimeAsync(10);
        return pending;
      })();
      toggle(page.root).click();
      typeDraft(page.root, 'Um gato');
      await vi.advanceTimersByTimeAsync(10);
      sendButton(page.root).click();
      await vi.advanceTimersByTimeAsync(10);
      expect(text(query(page.root, '[data-testid="image-placeholder"]'))).not.toContain(
        'Ainda gerando…',
      );

      await vi.advanceTimersByTimeAsync(30_000);
      page.fixture.detectChanges();

      expect(text(query(page.root, '[data-testid="image-placeholder"]'))).toContain(
        'Ainda gerando…',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('no modo imagem, "Anexar" fica aria-disabled e explica; com anexo, pede para removê-lo', async () => {
    const { root, update } = await renderImage(PAID);
    toggle(root).click();
    await update();
    const attach = query(root, 'button[aria-label="Anexar imagem"]');
    const picker = vi.spyOn(query(root, 'input[type="file"]') as HTMLInputElement, 'click');

    expect(attach.getAttribute('aria-disabled')).toBe('true');
    attach.click();
    await update();

    expect(picker).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Gerar imagem usa só a sua descrição.');
  });

  it('com imagem anexada, o modo imagem bloqueia o envio até remover o anexo', async () => {
    const encode = vi.fn(() =>
      Promise.resolve({
        dataUrl: 'data:image/jpeg;base64,/9j/',
        mimeType: 'image/jpeg' as const,
        width: 10,
        height: 10,
        bytes: 10,
      }),
    );
    TestBed.configureTestingModule({
      providers: [{ provide: ImageEncoder, useValue: { encode } }],
    });
    const { root, update } = await renderImage(PAID);
    const input = query(root, 'input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['x'], 'foto.png', { type: 'image/png' })],
    });
    input.dispatchEvent(new Event('change'));
    await update();
    toggle(root).click();
    typeDraft(root, 'Um gato');
    await update();

    const status = query(root, '[data-testid="image-attachment-conflict"]');
    expect(status.getAttribute('role')).toBe('status');
    expect(text(status)).toBe('Remova a imagem anexada para gerar uma imagem.');
    expect(sendButton(root).disabled).toBe(true);

    query(root, 'button[aria-label="Remover imagem"]').click();
    await update();
    expect(sendButton(root).disabled).toBe(false);
  });

  it('saldo que não cobre o pior caso (Plus): aria-disabled e aviso com o link de recarga', async () => {
    const { root, update } = await renderImage(PAID, { balance: 1_000_000 });
    expect(toggle(root).getAttribute('aria-disabled')).toBe('true');

    toggle(root).click();
    await update();

    expect(toggle(root).getAttribute('aria-pressed')).toBe('false');
    const notice = query(root, '[data-testid="image-notice"]');
    expect(notice.getAttribute('role')).toBe('status');
    expect(text(notice)).toContain(
      'Saldo insuficiente para gerar uma imagem (até ~2,5 pts; você tem 1 ponto). Recarregue para gerar.',
    );
    const link = query(notice, 'a') as HTMLAnchorElement;
    expect(text(link)).toBe('Ver recarga e planos');
    expect(link.getAttribute('href')).toBe('/planos?de=chat');
  });

  it('Free, conversa que já tem imagem: gera outra grátis, sem limite por conversa (#151)', async () => {
    const page = await renderImage(FREE, { planId: 'free', balance: 0 });
    await openWithImage(page);
    const { root, update } = page;
    expect(toggle(root).getAttribute('aria-disabled')).toBeNull();
    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (5 grátis hoje)');

    toggle(root).click();
    await update();

    expect(root.querySelector('[data-testid="image-notice"]')).toBeNull();
    expect(toggle(root).getAttribute('aria-pressed')).toBe('true');
    expect(root.textContent).not.toContain('cada conversa');
  });

  it('Free, grátis do dia esgotadas e saldo curto: custo e saldo no aviso', async () => {
    const { root, update } = await renderImage(FREE_USED, { planId: 'free', balance: 1_000_000 });
    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (grátis de hoje esgotadas)');
    toggle(root).click();
    await update();

    const notice = query(root, '[data-testid="image-notice"]');
    expect(text(notice)).toContain(
      'As 5 imagens grátis de hoje acabaram. Uma nova custa até ~2,5 pts e você tem 1 ponto. As grátis voltam à meia-noite (horário de Brasília). Faça uma recarga para continuar.',
    );
    expect(text(query(notice, 'a'))).toBe('Ver recarga');
  });

  it('Free com a imagem grátis pausada (#132) e sem saldo: não diz que a grátis já foi usada', async () => {
    const { root, update } = await renderImage(
      { ...FREE, dailyFree: null },
      { planId: 'free', balance: 1_000_000 },
    );
    const button = toggle(root);
    expect(button.getAttribute('aria-label')).toBe('Gerar imagem');
    button.click();
    await update();

    const notice = text(query(root, '[data-testid="image-notice"]'));
    expect(notice).toContain('Saldo insuficiente para gerar uma imagem');
    expect(notice).not.toContain('Você já usou');
    expect(notice).not.toContain('grátis');
  });

  it('saldo que cai a zero com o modo ligado aparece como "saldo 0 pts" (zero é dado)', async () => {
    const { root, update, data } = await renderImage(PAID);
    toggle(root).click();
    await update();

    data.balance$.next(0);
    await update();

    expect(text(query(root, '[data-testid="image-cost"]'))).toBe(
      'até ~2,5 pts por imagem · saldo 0 pts',
    );
  });

  it('Free, grátis do dia esgotadas mas com saldo: gera pago, com o custo e o estado esgotado', async () => {
    const { root, update } = await renderImage(FREE_USED, { planId: 'free', balance: 10_000_000 });
    toggle(root).click();
    await update();

    expect(root.querySelector('[data-testid="image-notice"]')).toBeNull();
    expect(text(query(root, '[data-testid="image-cost"]'))).toBe(
      'As grátis de hoje acabaram. Esta imagem custa até ~2,5 pts do seu saldo (10 pts).',
    );
  });

  it.each([
    [
      new ApiRequestError(
        'INSUFFICIENT_BALANCE',
        'Saldo insuficiente para gerar uma imagem. Recarregue para gerar.',
        402,
      ),
      'A imagem não foi gerada e nada foi cobrado. Saldo insuficiente para gerar uma imagem. Recarregue para gerar.',
    ],
    [
      new ApiRequestError('REQUEST_REFUSED', 'Não posso ajudar com esse pedido.', 422),
      'A imagem não foi gerada e nada foi cobrado. Não foi possível gerar esta imagem. Tente descrever de outro jeito.',
    ],
    [
      new ApiRequestError('CONTENT_BLOCKED', 'Conteúdo bloqueado.', 422),
      'A imagem não foi gerada e nada foi cobrado. Não foi possível gerar esta imagem. Tente descrever de outro jeito.',
    ],
  ])(
    'recusa do servidor (%s): alerta, devolve a descrição e mantém o modo',
    async (error, message) => {
      const { root, update } = await renderImage(PAID, {}, (fake) => {
        fake.generateImage.mockRejectedValue(error);
      });
      toggle(root).click();
      typeDraft(root, 'Um gato');
      await update();

      sendButton(root).click();
      await update();

      const alert = query(root, '[data-testid="chat-error"]');
      expect(alert.getAttribute('role')).toBe('alert');
      expect(text(alert)).toContain(message);
      expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe('Um gato');
      expect(toggle(root).getAttribute('aria-pressed')).toBe('true');
    },
  );

  it('Parar antes do start: "Geração cancelada. Nada foi cobrado." e a descrição volta', async () => {
    const { root, update } = await renderImage(PAID, {}, (fake) => {
      fake.generateImage.mockImplementation(
        (_id, _request, _onEvent, signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              resolve();
            });
          }),
      );
    });
    toggle(root).click();
    typeDraft(root, 'Um gato');
    await update();
    sendButton(root).click();
    await update();

    buttonByText(root, 'Parar').click();
    await update();

    expect(text(query(root, '[data-testid="chat-notice"]'))).toContain(
      'Geração cancelada. Nada foi cobrado.',
    );
    expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe('Um gato');
    expect(toggle(root).getAttribute('aria-pressed')).toBe('true');
  });

  it('Parar depois do start: avisa que a imagem segue no servidor e pode ser cobrada', async () => {
    const { root, update } = await renderImage(PAID, {}, (fake) => {
      fake.generateImage.mockImplementation(
        (_id, _request, onEvent, signal) =>
          new Promise<void>((resolve) => {
            onEvent({
              type: 'start',
              conversationId: 'c9',
              userMessageId: 'u9',
              assistantMessageId: 'a9',
            });
            signal.addEventListener('abort', () => {
              resolve();
            });
          }),
      );
    });
    toggle(root).click();
    typeDraft(root, 'Um gato');
    await update();
    sendButton(root).click();
    await update();

    buttonByText(root, 'Parar').click();
    await update();

    const status = query(root, '[data-testid="image-stop-notice"]');
    expect(status.getAttribute('role')).toBe('status');
    expect(text(status)).toBe(
      'Parando a exibição. A imagem já está sendo gerada no servidor e não dá para cancelar; ela pode ser cobrada e vai aparecer na conversa.',
    );
    expect((query(root, 'textarea') as HTMLTextAreaElement).value).toBe('');
  });

  describe('Parar depois do start: a resposta chega do Firestore (#126)', () => {
    async function stopAfterStart(planId: 'free' | 'plus' = 'plus') {
      const page = await renderImage(planId === 'free' ? FREE : PAID, { planId }, (fake) => {
        fake.generateImage.mockImplementation(
          (_id, _request, onEvent, signal) =>
            new Promise<void>((resolve) => {
              onEvent({
                type: 'start',
                conversationId: 'c9',
                userMessageId: 'u9',
                assistantMessageId: 'a9',
              });
              signal.addEventListener('abort', () => {
                resolve();
              });
            }),
        );
      });
      const { root, update } = page;
      toggle(root).click();
      typeDraft(root, 'Um gato');
      await update();
      sendButton(root).click();
      await update();
      buttonByText(root, 'Parar').click();
      await update();
      expect(root.querySelector('[data-testid="image-stop-notice"]')).not.toBeNull();
      return page;
    }

    it('com a imagem: tira o aviso, anuncia "Imagem gerada" e recarrega o catálogo', async () => {
      const { root, update, data, api } = await stopAfterStart('free');
      const catalogCalls = api.catalog.mock.calls.length;

      required(data.messages$.get('c9')).next([
        { id: 'u9', role: 'user', content: 'Um gato', status: 'complete' },
        {
          id: 'a9',
          role: 'assistant',
          content: '',
          status: 'complete',
          attachments: [{ id: 'g9', width: 1024, height: 1024, generated: true }],
        },
      ]);
      await update();

      expect(root.querySelector('[data-testid="image-stop-notice"]')).toBeNull();
      expect(text(query(root, '[data-testid="image-announcer"]'))).toBe('Imagem gerada');
      // O Free vê a grátis do dia atualizada.
      expect(api.catalog.mock.calls.length).toBe(catalogCalls + 1);
      expect(root.querySelectorAll('[role="log"] app-chat-image')).toHaveLength(1);
    });

    it('sem imagem (falhou no servidor): tira o aviso, sem anunciar nem recarregar', async () => {
      const { root, update, data, api } = await stopAfterStart();
      const catalogCalls = api.catalog.mock.calls.length;

      required(data.messages$.get('c9')).next([
        { id: 'u9', role: 'user', content: 'Um gato', status: 'complete' },
        { id: 'a9', role: 'assistant', content: '', status: 'error' },
      ]);
      await update();

      expect(root.querySelector('[data-testid="image-stop-notice"]')).toBeNull();
      expect(text(query(root, '[data-testid="image-announcer"]'))).not.toBe('Imagem gerada');
      expect(api.catalog.mock.calls.length).toBe(catalogCalls);
    });

    it('a resposta chegou antes do Parar: o aviso nem fica', async () => {
      const { root, update, data } = await renderImage(PAID, {}, (fake) => {
        fake.generateImage.mockImplementation(
          (_id, _request, onEvent, signal) =>
            new Promise<void>((resolve) => {
              onEvent({
                type: 'start',
                conversationId: 'c9',
                userMessageId: 'u9',
                assistantMessageId: 'a9',
              });
              signal.addEventListener('abort', () => {
                resolve();
              });
            }),
        );
      });
      toggle(root).click();
      typeDraft(root, 'Um gato');
      await update();
      sendButton(root).click();
      await update();
      required(data.messages$.get('c9')).next([
        { id: 'u9', role: 'user', content: 'Um gato', status: 'complete' },
        {
          id: 'a9',
          role: 'assistant',
          content: '',
          status: 'complete',
          attachments: [{ id: 'g9', width: 1024, height: 1024, generated: true }],
        },
      ]);
      await update();

      buttonByText(root, 'Parar').click();
      await update();

      expect(root.querySelector('[data-testid="image-stop-notice"]')).toBeNull();
      expect(text(query(root, '[data-testid="image-announcer"]'))).toBe('Imagem gerada');
    });

    it('outra mensagem que não é a resposta pendente: o aviso fica', async () => {
      const { root, update, data } = await stopAfterStart();

      required(data.messages$.get('c9')).next([
        { id: 'u9', role: 'user', content: 'Um gato', status: 'complete' },
      ]);
      await update();

      expect(root.querySelector('[data-testid="image-stop-notice"]')).not.toBeNull();
    });
  });

  it('o modo desliga ao abrir outra conversa e no Novo chat', async () => {
    const { root, update, data } = await renderImage(PAID);
    data.conversations$.next([{ id: 'c1', title: 'Bolos', updatedAt: null }]);
    toggle(root).click();
    await update();

    buttonByText(root, 'Bolos').click();
    await update();
    expect(toggle(root).getAttribute('aria-pressed')).toBe('false');

    toggle(root).click();
    await update();
    buttonByText(query(root, 'aside'), 'Novo chat').click();
    await update();
    expect(toggle(root).getAttribute('aria-pressed')).toBe('false');
  });

  it('Free: cada imagem grátis entregue diminui as restantes, na mesma conversa (#151)', async () => {
    const { root, update } = await renderImage(
      { ...PAID, dailyFree: { remaining: 2, limit: 5 } },
      { planId: 'free', balance: 0 },
      (fake) => {
        fake.generateImage.mockImplementation((_id, _request, onEvent) => {
          onEvent({
            type: 'start',
            conversationId: 'c9',
            userMessageId: crypto.randomUUID(),
            assistantMessageId: crypto.randomUUID(),
          });
          onEvent({
            type: 'done',
            emptyResponse: false,
            image: { attachmentId: crypto.randomUUID(), dailyFree: true },
          });
          return Promise.resolve();
        });
      },
    );
    const announcer = query(root, '[data-testid="free-images-announcer"]');
    expect(announcer.getAttribute('role')).toBe('status');
    expect(text(announcer)).toBe('');
    const generateOne = async () => {
      toggle(root).click();
      typeDraft(root, 'Um gato');
      await update();
      sendButton(root).click();
      await update();
    };

    await generateOne();
    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (1 grátis hoje)');
    expect(toggle(root).getAttribute('aria-disabled')).toBeNull();
    // A mesma região, que já estava no DOM, anuncia a contagem uma vez.
    expect(query(root, '[data-testid="free-images-announcer"]')).toBe(announcer);
    expect(text(announcer)).toBe('Resta 1 imagem grátis hoje.');

    await generateOne();
    // Esgotadas e sem saldo: indisponível até amanhã ou uma recarga.
    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (grátis de hoje esgotadas)');
    expect(toggle(root).getAttribute('aria-disabled')).toBe('true');
    expect(text(announcer)).toBe('As imagens grátis de hoje acabaram.');
  });

  it('Free: anuncia no plural quantas grátis restam depois de uma entregue', async () => {
    const { root, update } = await renderImage(FREE, { planId: 'free', balance: 0 }, (fake) => {
      fake.generateImage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c9',
          userMessageId: 'u9',
          assistantMessageId: 'a9',
        });
        onEvent({
          type: 'done',
          emptyResponse: false,
          image: { attachmentId: 'g9', dailyFree: true },
        });
        return Promise.resolve();
      });
    });
    toggle(root).click();
    typeDraft(root, 'Um gato');
    await update();
    sendButton(root).click();
    await update();

    expect(text(query(root, '[data-testid="free-images-announcer"]'))).toBe(
      'Restam 4 imagens grátis hoje.',
    );
  });

  it('Plus: imagem entregue não anuncia contagem de grátis', async () => {
    const { root, update } = await renderImage(PAID, {}, (fake) => {
      fake.generateImage.mockImplementation((_id, _request, onEvent) => {
        onEvent({
          type: 'start',
          conversationId: 'c9',
          userMessageId: 'u9',
          assistantMessageId: 'a9',
        });
        onEvent({
          type: 'done',
          emptyResponse: false,
          image: { attachmentId: 'g9', dailyFree: false },
        });
        return Promise.resolve();
      });
    });
    toggle(root).click();
    typeDraft(root, 'Um gato');
    await update();
    sendButton(root).click();
    await update();

    expect(text(query(root, '[data-testid="free-images-announcer"]'))).toBe('');
  });

  it('custo de 1 ponto exato fica no singular no aviso e ao lado do campo (#151)', async () => {
    const { root, update } = await renderImage(
      { ...PAID, worstCaseMicropoints: 1_000_000 },
      { balance: 1_000_000 },
    );
    toggle(root).click();
    await update();

    expect(text(query(root, '[data-testid="image-cost"]'))).toBe(
      'até ~1 ponto por imagem · saldo 1 ponto',
    );
  });

  it('esgotadas com saldo de 1 ponto: singular no saldo', async () => {
    const { root, update } = await renderImage(
      { ...FREE_USED, worstCaseMicropoints: 1_000_000 },
      { planId: 'free', balance: 1_000_000 },
    );
    toggle(root).click();
    await update();

    expect(text(query(root, '[data-testid="image-cost"]'))).toBe(
      'As grátis de hoje acabaram. Esta imagem custa até ~1 ponto do seu saldo (1 ponto).',
    );
  });

  it('Free: imagem paga entregue (fora da grátis) não mexe na contagem', async () => {
    const { root, update } = await renderImage(
      FREE_USED,
      { planId: 'free', balance: 10_000_000 },
      (fake) => {
        fake.generateImage.mockImplementation((_id, _request, onEvent) => {
          onEvent({
            type: 'start',
            conversationId: 'c9',
            userMessageId: 'u9',
            assistantMessageId: 'a9',
          });
          onEvent({
            type: 'done',
            emptyResponse: false,
            image: { attachmentId: 'g9', dailyFree: false },
          });
          return Promise.resolve();
        });
      },
    );
    toggle(root).click();
    typeDraft(root, 'Um gato');
    await update();
    sendButton(root).click();
    await update();

    expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem (grátis de hoje esgotadas)');
  });

  it('a imagem gerada aparece na conversa com a descrição no texto alternativo', async () => {
    const page = await renderImage(PAID);
    await openWithImage(page);
    await page.update();

    const image = query(page.root, 'app-chat-image img') as HTMLImageElement;
    expect(image.alt).toBe('Imagem gerada: Um gato');
    expect(page.root.textContent).toContain('Gerada por IA');
    expect(page.api.generatedImage).toHaveBeenCalledWith('c1', 'g1');
  });
});
