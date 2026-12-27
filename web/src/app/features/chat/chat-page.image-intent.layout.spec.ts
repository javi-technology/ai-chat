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
 * Layout da sugestão de imagem (#152) em 320, 359, 360 e 1440 px, claro e
 * escuro: a sugestão "Gerar imagem?", o chip ligado depois do clique, a
 * sugestão dispensada, a rolagem ancorada no fim, o aviso da falha e o cartão
 * de cobrança da nova tentativa paga.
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

const CLEAR = 'Gere uma imagem de um gato astronauta';

/** Imagem que falha depois do `start`: o aviso oferece seguir pela descrição. */
const failingImage = (_id: unknown, _request: unknown, onEvent: unknown) => {
  const emit = onEvent as (event: StreamEvent) => void;
  emit({ type: 'start', conversationId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' });
  emit({
    type: 'error',
    code: 'IMAGE_GENERATION_UNAVAILABLE',
    message: 'A geração de imagem está indisponível no momento. Tente de novo mais tarde.',
  });
  return Promise.resolve();
};

function message(id: string, role: ChatMessageView['role'], content: string): ChatMessageView {
  return { id, role, content, status: 'complete' };
}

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

function suggestionOf(root: HTMLElement) {
  return {
    row: query(root, '[data-testid="image-suggestion-row"]'),
    button: query(root, 'button[data-testid="image-suggestion"]') as HTMLButtonElement,
    hint: query(root, '[data-testid="image-suggestion-hint"]'),
    dismiss: query(root, 'button[aria-label="Dispensar sugestão"]') as HTMLButtonElement,
  };
}

/** Faz uma imagem falhar pela faísca: o aviso traz "Responder em texto" e "Tentar de novo". */
async function failImage(root: HTMLElement, update: () => Promise<void>) {
  query(root, 'button[data-testid="image-mode"]').click();
  await update();
  await typeDraft(root, update, 'Um gato laranja');
  buttonByText(root, 'Enviar').click();
  await update();
  await update();
  return query(root, '[data-testid="chat-error"]');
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

    it('sugestão em linha própria: botão de contorno e ✕ de 44 px, apoio legível, sem ligar o modo', async () => {
      const { root, update } = await render();

      await typeDraft(root, update, CLEAR);

      const { row, button, hint, dismiss } = suggestionOf(root);
      composerLayout(root);
      expectInsideViewport({ linha: row, sugestão: button, apoio: hint, '✕': dismiss });
      expectTouchTarget('sugestão', button);
      expectTouchTarget('✕ da sugestão', dismiss);
      expectAaText({ sugestão: button, apoio: hint, '✕': dismiss });
      // Linha própria: abaixo do campo e acima da linha do seletor de modelo.
      const actions = query(root, '[data-testid="composer-actions"]').getBoundingClientRect();
      const field = query(root, 'textarea').getBoundingClientRect();
      expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(field.bottom - 0.5);
      expect(dismiss.getBoundingClientRect().bottom).toBeLessThanOrEqual(actions.top + 0.5);
      // Não depende só da cor: contorno visível e o texto com "?", sem o ✕ do chip.
      const style = getComputedStyle(button);
      expect(style.borderTopStyle).toBe('solid');
      expect(parseFloat(style.borderTopWidth)).toBeGreaterThanOrEqual(1);
      expect(button.textContent.trim()).toBe('Gerar imagem?');
      expect(root.querySelector('[data-testid="image-chip"]')).toBeNull();
    });

    it('chip ligado depois do clique: preenchido, com o ✕ de 44 px e o custo legível', async () => {
      const { root, update } = await render();
      await typeDraft(root, update, CLEAR);

      suggestionOf(root).button.click();
      await update();

      const chip = query(root, '[data-testid="image-chip"]');
      const off = query(chip, 'button[aria-label="Sair de Gerar imagem"]');
      expect(root.querySelector('[data-testid="image-suggestion-row"]')).toBeNull();
      composerLayout(root);
      expectInsideViewport({ chip, custo: query(root, '[data-testid="image-cost"]') });
      expectTouchTarget('✕ do chip', off);
      expectAaText({ chip, custo: query(root, '[data-testid="image-cost"]') });
      expect(getComputedStyle(chip).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
      expect(document.activeElement).toBe(query(root, 'textarea'));
    });

    it('sugestão dispensada: a linha sai, o compositor fica inteiro e o foco volta ao campo', async () => {
      const { root, update } = await render();
      await typeDraft(root, update, CLEAR);

      suggestionOf(root).dismiss.click();
      await update();

      expect(root.querySelector('[data-testid="image-suggestion-row"]')).toBeNull();
      expect(root.querySelector('[data-testid="image-chip"]')).toBeNull();
      composerLayout(root);
      expect(document.activeElement).toBe(query(root, 'textarea'));
    });

    it('a rolagem não pula quando a sugestão aparece: o fim da conversa segue à vista', async () => {
      const { data, root, update } = await render();
      buttonByText(root, 'Praia').click();
      await update();
      required(data.messages$.get('c1')).next(
        Array.from({ length: 24 }, (_, index) =>
          message(
            `m${String(index)}`,
            index % 2 ? 'assistant' : 'user',
            `Mensagem ${String(index)}`,
          ),
        ),
      );
      await update();
      const log = query(root, '[role="log"]');
      const toEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight;
      await expect
        .poll(async () => {
          await update();
          return toEnd();
        })
        .toBeLessThanOrEqual(1);

      await typeDraft(root, update, CLEAR);
      expect(root.querySelector('[data-testid="image-suggestion-row"]')).not.toBeNull();

      // A folga do log segue a altura do compositor (ResizeObserver, assíncrono).
      const form = query(root, 'main > form');
      await expect
        .poll(async () => {
          await update();
          return parseFloat(getComputedStyle(required(log.firstElementChild)).paddingBottom);
        })
        .toBe(form.offsetHeight + 24);
      await expect
        .poll(async () => {
          await update();
          return toEnd();
        })
        .toBeLessThanOrEqual(1);
      const last = required(Array.from(log.querySelectorAll('article')).at(-1));
      const composerTop = required(query(root, 'textarea').parentElement).getBoundingClientRect()
        .top;
      expect(last.getBoundingClientRect().bottom, 'atrás do compositor').toBeLessThanOrEqual(
        composerTop,
      );
    });

    it('aviso da falha com "Responder em texto" e "Tentar de novo": inteiro, 44 px, AA', async () => {
      const { data, root, update } = await render(10_000_000, failingImage);
      const alert = await failImage(root, update);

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

    it('cartão de cobrança da nova tentativa paga acima do compositor: inteiro, 44 px, AA', async () => {
      const { root, update } = await render(10_000_000, failingImage);
      const alert = await failImage(root, update);

      buttonByText(alert, 'Tentar de novo').click();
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
  });
});
