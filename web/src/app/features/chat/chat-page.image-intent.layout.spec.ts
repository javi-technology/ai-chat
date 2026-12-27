import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { BillingStatus, CatalogResponse, ImageGeneration, StreamEvent } from '@ai-chat/shared';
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
  touchTarget,
  useTheme,
  useViewport,
} from '../../../testing/layout';
import { ChatPage } from './chat-page';

/**
 * Layout da intenção de imagem (#152) em 320, 359, 360 e 1440 px, claro e
 * escuro: chip detectado, cartão de cobrança paga e cartão de desambiguação.
 */

const CATALOG: CatalogResponse = {
  planId: 'plus',
  balance: { availableMicropoints: 0, nextExpiration: null },
  freeModels: null,
  pause: null,
  imageGeneration: null,
  models: [
    {
      id: 'm1',
      brand: 'claude',
      indicativeMicropoints: 350_000,
      contextTokens: 8000,
      acceptsImages: true,
    },
  ],
};

const PAID: ImageGeneration = {
  indicativeMicropoints: 1_500_000,
  worstCaseMicropoints: 2_500_000,
  dailyFree: null,
};

const BILLING: BillingStatus = {
  enabled: false,
  planId: 'plus',
  planSource: 'manual',
  plans: [],
  subscription: null,
};

const LONG_PROMPT =
  'foto de um pôr do sol na praia de Copacabana com o Pão de Açúcar ao fundo e muitas nuvens';

const CARD: ChatMessageView = {
  id: 'i1',
  role: 'user',
  content: LONG_PROMPT,
  status: 'complete',
  intent: 'pending',
};

async function render(
  balance = 10_000_000,
  generateImage: (...args: unknown[]) => Promise<void> = () => new Promise<void>(() => undefined),
) {
  const data = new FakeChatData();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ChatData, useValue: data },
      {
        provide: ChatApi,
        useValue: {
          catalog: () => Promise.resolve({ ...CATALOG, imageGeneration: PAID }),
          sendMessage: () => new Promise<void>(() => undefined),
          generateImage,
          createImageIntent: () => new Promise(() => undefined),
        },
      },
      { provide: BillingApi, useValue: { status: () => Promise.resolve(BILLING) } },
    ],
  });
  const fixture = TestBed.createComponent(ChatPage);
  const update = () => settle(fixture);
  await update();
  data.balance$.next(balance);
  data.conversations$.next([{ id: 'c1', title: 'Praia', updatedAt: new Date() }]);
  await update();
  return { data, root: fixture.nativeElement as HTMLElement, update };
}

async function typeDraft(root: HTMLElement, update: () => Promise<void>, text: string) {
  const box = query(root, 'textarea') as HTMLTextAreaElement;
  box.value = text;
  box.dispatchEvent(new Event('input'));
  await update();
}

function backgroundOf(element: Element): string {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color !== 'rgba(0, 0, 0, 0)') return color;
  }
  return getComputedStyle(document.body).backgroundColor;
}

function expectAaText(elements: Record<string, Element>): void {
  for (const [name, element] of Object.entries(elements)) {
    const ratio = contrastRatio(getComputedStyle(element).color, backgroundOf(element));
    expect.soft(ratio, `contraste de ${name}`).toBeGreaterThanOrEqual(4.5);
  }
}

function expectTouchTarget(name: string, element: HTMLElement): void {
  const box = element.getBoundingClientRect();
  const before = getComputedStyle(element, '::before');
  const target =
    before.content === 'none' || before.position !== 'absolute' ? box : touchTarget(element);
  expect.soft(target.width, `${name}: largura do alvo`).toBeGreaterThanOrEqual(44);
  expect.soft(target.height, `${name}: altura do alvo`).toBeGreaterThanOrEqual(44);
}

function composerLayout(root: HTMLElement): void {
  expectNoHorizontalOverflow({
    'coluna do chat': query(root, 'main'),
    compositor: query(root, 'main > form'),
    'ações do compositor': query(root, '[data-testid="composer-actions"]'),
  });
}

describe.each(VIEWPORTS)('intenção de imagem em $width px (#152)', (viewport) => {
  beforeEach(async () => {
    localStorage.clear();
    await useViewport(viewport);
  });
  afterEach(async () => {
    localStorage.clear();
    await useTheme('light');
  });

  describe.each(THEMES)('tema %s', (theme) => {
    beforeEach(async () => {
      await useTheme(theme);
    });

    it('chip detectado no compositor: cabe, com o ✕ de 44 px e o custo legível', async () => {
      const { root, update } = await render();

      await typeDraft(root, update, 'Gere uma imagem de um gato astronauta');

      const chip = query(root, '[data-testid="image-chip"]');
      const off = query(chip, 'button[aria-label="Sair de Gerar imagem"]');
      composerLayout(root);
      expectInsideViewport({ chip, custo: query(root, '[data-testid="image-cost"]') });
      expectTouchTarget('✕ do chip', off);
      expectAaText({ chip, custo: query(root, '[data-testid="image-cost"]') });
    });

    it('cartão de cobrança paga acima do compositor: inteiro, botões de 44 px, texto AA', async () => {
      const { root, update } = await render();
      await typeDraft(root, update, 'Gere uma imagem de um gato astronauta');

      buttonByText(root, 'Enviar').click();
      await update();

      const card = query(root, '[data-testid="image-cost-confirm"]');
      const box = required(query(root, 'textarea').parentElement);
      expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        box.getBoundingClientRect().top + 0.5,
      );
      composerLayout(root);
      expectInsideViewport({ cartão: card });
      for (const label of ['Gerar por até ~2,5 pts', 'Enviar como texto', 'Cancelar']) {
        const button = buttonByText(card, label);
        expectInsideViewport({ [label]: button });
        expectTouchTarget(label, button);
        expectAaText({ [label]: button });
      }
      expectAaText({
        título: required(card.querySelector('p.font-medium')),
        detalhe: required(card.querySelector('p.text-text-muted')),
      });
      expect(document.activeElement).toBe(buttonByText(card, 'Cancelar'));
    });

    it('cartão de desambiguação na conversa: inteiro, botões de 44 px, texto AA', async () => {
      const { data, root, update } = await render();
      buttonByText(root, 'Praia').click();
      await update();
      required(data.messages$.get('c1')).next([CARD]);
      await update();

      const card = query(root, '[data-testid="image-intent-card"]');
      expectNoHorizontalOverflow({
        'coluna do chat': query(root, 'main'),
        mensagens: query(root, '[role="log"]'),
      });
      expectInsideViewport({ cartão: card });
      for (const label of ['Gerar imagem · até ~2,5 pts', 'Responder em texto']) {
        const button = buttonByText(card, label);
        expectInsideViewport({ [label]: button });
        expectTouchTarget(label, button);
        expectAaText({ [label]: button });
      }
      expectAaText({ pergunta: required(card.querySelector('p.font-medium')) });
    });

    it('aviso da falha com "Responder em texto" e "Tentar de novo": inteiro, 44 px, AA', async () => {
      const { data, root, update } = await render(10_000_000, (_id, _request, onEvent) => {
        const emit = onEvent as (event: StreamEvent) => void;
        emit({
          type: 'start',
          conversationId: 'c1',
          userMessageId: 'u1',
          assistantMessageId: 'a1',
        });
        emit({
          type: 'error',
          code: 'IMAGE_GENERATION_UNAVAILABLE',
          message: 'A geração de imagem está indisponível no momento. Tente de novo mais tarde.',
        });
        return Promise.resolve();
      });
      query(root, 'button[data-testid="image-mode"]').click();
      await update();
      await typeDraft(root, update, 'Um gato laranja');
      buttonByText(root, 'Enviar').click();
      await update();
      await update();

      const alert = query(root, '[data-testid="chat-error"]');
      expectNoHorizontalOverflow({
        'coluna do chat': query(root, 'main'),
        mensagens: query(root, '[role="log"]'),
      });
      expectInsideViewport({ aviso: alert });
      for (const label of ['Responder em texto', 'Tentar de novo']) {
        const button = buttonByText(alert, label);
        expectInsideViewport({ [label]: button });
        expectTouchTarget(label, button);
        expectAaText({ [label]: button });
      }
      expect(document.activeElement).toBe(buttonByText(alert, 'Responder em texto'));

      // Saldo que caiu (revisão do Prumo): "Tentar de novo" indisponível, com o motivo.
      data.balance$.next(1_000_000);
      await update();
      const reason = query(root, '#failed-image-reason');
      expectInsideViewport({ motivo: reason });
      expectAaText({ motivo: reason });
      expectTouchTarget('Tentar de novo', buttonByText(alert, 'Tentar de novo'));
      expectNoHorizontalOverflow({ 'coluna do chat': query(root, 'main') });
    });

    it('cartão com a geração bloqueada: o motivo cabe e é legível', async () => {
      const { data, root, update } = await render(1_000_000);
      buttonByText(root, 'Praia').click();
      await update();
      required(data.messages$.get('c1')).next([CARD]);
      await update();

      const card = query(root, '[data-testid="image-intent-card"]');
      const reason = required(card.querySelector('p.text-text-muted'));
      expectInsideViewport({ cartão: card, motivo: reason });
      expectAaText({
        motivo: reason,
        'Responder em texto': buttonByText(card, 'Responder em texto'),
      });
    });
  });
});
