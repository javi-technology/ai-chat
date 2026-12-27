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
import { IMAGE_INTENT_CASES, IMAGE_INTENT_PROBES } from '@ai-chat/shared/image-intent-probes';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import { ChatData } from '../../core/chat/chat-data';
import { ImageEncoder, type EncodedImage } from '../../core/chat/image-encoder';
import { buttonByText, query, required } from '../../../testing/dom';
import { FakeAuthGateway, settle } from '../../../testing/fake-auth-gateway';
import { FakeChatData } from '../../../testing/fake-chat-data';
import { OBJECT_URLS } from './chat-image/chat-image';
import { ChatPage } from './chat-page';

/**
 * Intenção de gerar imagem no prompt (#152): a detecção só sugere. A sugestão
 * "Gerar imagem?" liga o modo imagem só com o clique, igual à faísca; enviar
 * sem clicar manda sempre como texto.
 */

const CATALOG: CatalogResponse = {
  planId: 'plus',
  balance: { availableMicropoints: 0, nextExpiration: null },
  freeModels: null,
  imageGeneration: null,
  pause: null,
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

/** Plus/Pro: até 2,5 pts por imagem. */
const PAID: ImageGeneration = {
  indicativeMicropoints: 1_500_000,
  worstCaseMicropoints: 2_500_000,
  dailyFree: null,
};
/** Free com 4 das 5 grátis do dia (#151). */
const FREE: ImageGeneration = { ...PAID, dailyFree: { remaining: 4, limit: 5 } };

const CLEAR = 'Gere uma imagem de um gato astronauta';
const AMBIGUOUS = 'foto de um pôr do sol na praia';
const SUGGESTION_ANNOUNCEMENT =
  'Sugestão: gerar imagem. Ative o chip Gerar imagem para criar a imagem; sem ele, a mensagem vai como texto.';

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

const BILLING: BillingStatus = {
  enabled: false,
  planId: 'plus',
  planSource: 'manual',
  plans: [],
  subscription: null,
};

const ENCODED: EncodedImage = {
  dataUrl: 'data:image/jpeg;base64,/9j/',
  mimeType: 'image/jpeg',
  width: 1568,
  height: 1176,
  bytes: 200_000,
};

async function render(
  imageGeneration: ImageGeneration | null = PAID,
  {
    planId = 'plus',
    balance = 10_000_000,
    pause = null,
  }: {
    planId?: 'free' | 'plus';
    balance?: number;
    pause?: CatalogResponse['pause'];
  } = {},
) {
  const data = new FakeChatData();
  const api = fakeApi();
  api.catalog.mockResolvedValue({ ...CATALOG, planId, imageGeneration, pause });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ChatData, useValue: data },
      { provide: ChatApi, useValue: api },
      { provide: BillingApi, useValue: { status: () => Promise.resolve(BILLING) } },
      { provide: OBJECT_URLS, useValue: { create: () => 'blob:gerada', revoke: vi.fn() } },
      { provide: ImageEncoder, useValue: { encode: () => Promise.resolve(ENCODED) } },
    ],
  });
  const fixture = TestBed.createComponent(ChatPage);
  await settle(fixture);
  data.balance$.next(balance);
  await settle(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { data, api, fixture, root, update: () => settle(fixture) };
}

type Page = Awaited<ReturnType<typeof render>>;

function box(root: HTMLElement): HTMLTextAreaElement {
  return query(root, 'textarea') as HTMLTextAreaElement;
}

async function typeDraft(page: Page, text: string): Promise<void> {
  const field = box(page.root);
  field.value = text;
  field.dispatchEvent(new Event('input'));
  await page.update();
}

function chip(root: HTMLElement): HTMLElement | null {
  return root.querySelector('[data-testid="image-chip"]');
}

function toggle(root: HTMLElement): HTMLButtonElement {
  return query(root, 'button[data-testid="image-mode"]') as HTMLButtonElement;
}

function text(element: Element): string {
  return element.textContent.replace(/\s+/g, ' ').trim();
}

function announcer(root: HTMLElement): string {
  return text(query(root, '[data-testid="image-announcer"]'));
}

async function send(page: Page): Promise<void> {
  buttonByText(page.root, 'Enviar').click();
  await page.update();
}

async function attach(page: Page): Promise<void> {
  const input = query(page.root, 'input[type="file"]') as HTMLInputElement;
  const file = new File(['x'], 'foto.png', { type: 'image/png' });
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new Event('change'));
  await page.update();
  await page.update();
}

/** Abre a conversa `c1`, vazia. */
async function openConversation(page: Page): Promise<void> {
  page.data.conversations$.next([{ id: 'c1', title: 'Praia', updatedAt: null }]);
  await page.update();
  buttonByText(page.root, 'Praia').click();
  await page.update();
  required(page.data.messages$.get('c1')).next([]);
  await page.update();
}

function suggestion(root: HTMLElement): HTMLButtonElement | null {
  return root.querySelector('button[data-testid="image-suggestion"]');
}

function dismissButton(root: HTMLElement): HTMLButtonElement {
  return query(root, 'button[aria-label="Dispensar sugestão"]') as HTMLButtonElement;
}

/** Envio de texto entregue: `start` e `done`, como a API manda. */
function deliverText(page: Page): void {
  page.api.sendMessage.mockImplementation((_id, _request, onEvent) => {
    onEvent({ type: 'start', conversationId: 'c7', userMessageId: 'u7', assistantMessageId: 'a7' });
    onEvent({ type: 'done', emptyResponse: false });
    return Promise.resolve();
  });
}

describe('ChatPage: sugestão "Gerar imagem?" (#152)', () => {
  it('pedido claro mostra a sugestão de contorno, com a faísca, sem ligar o modo imagem', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);

    const button = required(suggestion(page.root));
    expect(text(button)).toBe('Gerar imagem?');
    expect(button.getAttribute('aria-label')).toBe(
      'Gerar imagem com este texto. Custa até ~2,5 pts',
    );
    expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    // Contorno e fundo neutro; o chip ligado é preenchido e tem o ✕.
    expect(button.className).toContain('border');
    expect(button.className).toContain('bg-surface');
    expect(button.getAttribute('aria-pressed')).toBeNull();
    expect(text(query(page.root, '[data-testid="image-suggestion-hint"]'))).toBe(
      'Parece um pedido de imagem. Se não ativar, a mensagem vai como texto. Custa até ~2,5 pts.',
    );
    expect(chip(page.root)).toBeNull();
    expect(toggle(page.root).getAttribute('aria-pressed')).toBe('false');
    expect(box(page.root).placeholder).toBe('Escreva sua mensagem');
  });

  it('prompt ambíguo também sugere; texto sem pedido a esconde', async () => {
    const page = await render();
    await typeDraft(page, AMBIGUOUS);
    expect(suggestion(page.root)).not.toBeNull();

    await typeDraft(page, 'Explique a fotossíntese');
    expect(suggestion(page.root)).toBeNull();
  });

  it('negações e perguntas de como fazer não mostram a sugestão', async () => {
    const page = await render();
    const none = Object.values(IMAGE_INTENT_CASES)
      .flat()
      .filter(([, expected]) => expected === 'none')
      .map(([prompt]) => prompt);
    const shown: string[] = [];
    for (const prompt of none) {
      await typeDraft(page, prompt);
      if (suggestion(page.root)) shown.push(prompt);
    }
    expect(shown).toEqual([]);
  });

  it('no Free com grátis, o nome e a linha de apoio trazem a contagem', async () => {
    const page = await render(FREE, { planId: 'free', balance: 0 });
    await typeDraft(page, CLEAR);

    expect(required(suggestion(page.root)).getAttribute('aria-label')).toBe(
      'Gerar imagem com este texto. 4 grátis hoje',
    );
    expect(text(query(page.root, '[data-testid="image-suggestion-hint"]'))).toBe(
      'Parece um pedido de imagem. Se não ativar, a mensagem vai como texto. 4 imagens grátis hoje.',
    );
  });

  it('anuncia uma vez em role="status", sem repetir enquanto digita, e nunca o anúncio antigo', async () => {
    const page = await render();
    const region = query(page.root, '[data-testid="image-announcer"]');
    expect(region.getAttribute('role')).toBe('status');

    await typeDraft(page, CLEAR);
    expect(announcer(page.root)).toBe(SUGGESTION_ANNOUNCEMENT);

    // Some e volta enquanto a pessoa digita: não repete.
    await typeDraft(page, 'Gere uma');
    await typeDraft(page, `${CLEAR} de capacete`);
    expect(suggestion(page.root)).not.toBeNull();
    expect(announcer(page.root)).toBe('');
    expect(page.root.textContent).not.toContain('Modo imagem ativado pelo texto');

    // Campo limpo: a próxima mensagem anuncia de novo.
    await typeDraft(page, '');
    await typeDraft(page, CLEAR);
    expect(announcer(page.root)).toBe(SUGGESTION_ANNOUNCEMENT);
  });

  it('o clique liga o modo imagem igual à faísca: chip preenchido com o custo, foco no campo', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);

    required(suggestion(page.root)).click();
    await page.update();

    expect(suggestion(page.root)).toBeNull();
    expect(text(required(chip(page.root)))).toContain('Gerar imagem');
    expect(query(page.root, 'button[aria-label="Sair de Gerar imagem"]')).not.toBeNull();
    expect(text(query(page.root, '[data-testid="image-cost"]'))).toContain('até ~2,5 pts');
    expect(toggle(page.root).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(box(page.root));
  });

  it('pago com saldo: depois do clique, o Enviar gera direto, sem cartão de confirmação', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);
    required(suggestion(page.root)).click();
    await page.update();

    await send(page);

    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    const [, request] = required(page.api.generateImage.mock.calls[0]);
    expect(request).toMatchObject({ prompt: CLEAR, announcedFree: false });
    expect(page.api.sendMessage).not.toHaveBeenCalled();
  });

  it('Free com a grátis do dia: depois do clique, o Enviar gera pela grátis', async () => {
    const page = await render(FREE, { planId: 'free', balance: 0 });
    await typeDraft(page, CLEAR);
    required(suggestion(page.root)).click();
    await page.update();

    await send(page);

    const [, request] = required(page.api.generateImage.mock.calls[0]);
    expect(request).toMatchObject({ prompt: CLEAR, announcedFree: true });
  });

  it('pago sem saldo: o clique não liga o modo e mostra o motivo aprovado; o envio vai como texto', async () => {
    const page = await render(PAID, { balance: 1_000_000 });
    await typeDraft(page, CLEAR);

    required(suggestion(page.root)).click();
    await page.update();

    expect(chip(page.root)).toBeNull();
    expect(text(query(page.root, '[data-testid="image-notice"]'))).toContain(
      'Saldo insuficiente para gerar uma imagem (até ~2,5 pts; você tem 1 ponto). Recarregue para gerar.',
    );
    await send(page);
    expect(page.api.generateImage).not.toHaveBeenCalled();
    expect(required(page.api.sendMessage.mock.calls[0])[1].content).toBe(CLEAR);
  });

  it('na pausa (#132), a sugestão fica aria-disabled com o motivo, como a faísca', async () => {
    const page = await render(PAID, {
      pause: { scope: 'all', resumesAt: '2026-12-28T03:00:00.000Z' },
    });
    await typeDraft(page, CLEAR);

    const button = required(suggestion(page.root));
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-describedby')).toBe(
      toggle(page.root).getAttribute('aria-describedby'),
    );
    button.click();
    await page.update();
    expect(chip(page.root)).toBeNull();
  });

  it('o ✕ dispensa a sugestão, de 44 px, em linha própria, e devolve o foco ao campo', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);

    const dismiss = dismissButton(page.root);
    expect(dismiss.className).toContain('size-11');
    // Linha própria, fora da linha do seletor de modelo.
    expect(dismiss.closest('[data-testid="composer-actions"]')).toBeNull();
    dismiss.click();
    await page.update();

    expect(suggestion(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
    // Não volta para a mesma mensagem enquanto ela é editada.
    await typeDraft(page, `${CLEAR} de capacete`);
    expect(suggestion(page.root)).toBeNull();
  });

  it('dispensada, volta depois da limpeza do campo ou do envio', async () => {
    const page = await render();
    deliverText(page);
    await typeDraft(page, CLEAR);
    dismissButton(page.root).click();
    await page.update();

    await typeDraft(page, '');
    await typeDraft(page, CLEAR);
    expect(suggestion(page.root)).not.toBeNull();

    dismissButton(page.root).click();
    await page.update();
    await send(page);
    expect(page.api.generateImage).not.toHaveBeenCalled();
    await typeDraft(page, CLEAR);
    expect(suggestion(page.root)).not.toBeNull();
  });

  it('o ✕ do chip ligado pela sugestão desliga o modo e dispensa a sugestão desta mensagem', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);
    required(suggestion(page.root)).click();
    await page.update();

    query(page.root, 'button[aria-label="Sair de Gerar imagem"]').click();
    await page.update();

    expect(chip(page.root)).toBeNull();
    expect(suggestion(page.root)).toBeNull();
    await send(page);
    expect(page.api.generateImage).not.toHaveBeenCalled();
  });

  it('com imagem anexada não há sugestão; a faísca continua', async () => {
    const page = await render();
    await attach(page);
    await typeDraft(page, CLEAR);

    expect(suggestion(page.root)).toBeNull();
    expect(page.root.querySelector('button[data-testid="image-mode"]')).not.toBeNull();
  });

  it('com o modo ligado pela faísca, não há sugestão', async () => {
    const page = await render();
    toggle(page.root).click();
    await page.update();
    await typeDraft(page, CLEAR);

    expect(suggestion(page.root)).toBeNull();
    expect(chip(page.root)).not.toBeNull();
  });

  it('a faísca liga o modo e, pago, gera direto, sem cartão de confirmação', async () => {
    const page = await render();
    toggle(page.root).click();
    await page.update();
    await typeDraft(page, 'um gato');
    await send(page);

    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    expect(required(page.api.generateImage.mock.calls[0])[1].prompt).toBe('um gato');
  });
});

describe('ChatPage: enviar sem clicar na sugestão manda texto (#152)', () => {
  it('nenhuma sonda da Lupa gera imagem, abre cartão ou cobra imagem', async () => {
    const page = await render(FREE, { planId: 'free', balance: 10_000_000 });
    deliverText(page);
    const notText: string[] = [];
    for (const [index, prompt] of IMAGE_INTENT_PROBES.entries()) {
      await typeDraft(page, prompt);
      await send(page);
      const call = page.api.sendMessage.mock.calls[index];
      if (call?.[1].content !== prompt.trim()) notText.push(prompt);
    }
    expect(notText).toEqual([]);
    expect(page.api.generateImage).not.toHaveBeenCalled();
    expect(page.api.sendMessage).toHaveBeenCalledTimes(IMAGE_INTENT_PROBES.length);
    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    expect(page.root.querySelector('[data-testid="image-intent-card"]')).toBeNull();
  });

  it('a API da web não tem mais o cartão de desambiguação', () => {
    expect('createImageIntent' in ChatApi.prototype).toBe(false);
  });
});

describe('ChatPage: depois da falha da imagem (#152, ajuste da Ateliê)', () => {
  const FAILURE: StreamEvent = {
    type: 'error',
    code: 'IMAGE_GENERATION_UNAVAILABLE',
    message: 'A geração de imagem está indisponível no momento. Tente de novo mais tarde.',
  };

  /** Gera pela faísca uma imagem que falha depois do `start`. */
  async function failedImage(generation: ImageGeneration = PAID, planId: 'free' | 'plus' = 'plus') {
    const page = await render(generation, { planId, balance: planId === 'free' ? 0 : 10_000_000 });
    page.api.generateImage.mockImplementationOnce((_id, _request, onEvent) => {
      onEvent({
        type: 'start',
        conversationId: 'c9',
        userMessageId: 'u9',
        assistantMessageId: 'a9',
      });
      onEvent(FAILURE);
      return Promise.resolve();
    });
    toggle(page.root).click();
    await page.update();
    await typeDraft(page, 'Um gato laranja');
    await send(page);
    await page.update();
    return page;
  }

  function alertOf(root: HTMLElement): HTMLElement {
    return query(root, '[data-testid="chat-error"]');
  }

  it('o aviso oferece "Responder em texto" e "Tentar de novo", de 44 px, com o foco no primeiro', async () => {
    const page = await failedImage();

    const alert = alertOf(page.root);
    expect(text(alert)).toContain('A imagem não foi gerada e nada foi cobrado.');
    const buttons = [...alert.querySelectorAll('button')];
    expect(buttons.map((b) => text(b))).toEqual(['Responder em texto', 'Tentar de novo']);
    for (const button of buttons) expect(button.className).toContain('min-h-11');
    expect(document.activeElement).toBe(buttons[0]);
    expect(box(page.root).value).toBe('');
  });

  it('"Responder em texto" reaproveita a descrição gravada, sem a redigitar', async () => {
    const page = await failedImage();

    buttonByText(alertOf(page.root), 'Responder em texto').click();
    await page.update();

    const [conversationId, request] = required(page.api.sendMessage.mock.calls[0]);
    expect(conversationId).toBe('c9');
    expect(request).toMatchObject({ content: 'Um gato laranja', retryOf: 'u9', modelId: 'm1' });
    expect(request.images).toBeUndefined();
    expect(page.root.querySelector('[data-testid="chat-error"]')).toBeNull();
  });

  it('"Tentar de novo" no pago abre o cartão de cobrança e só gera depois de confirmar', async () => {
    const page = await failedImage();

    buttonByText(alertOf(page.root), 'Tentar de novo').click();
    await page.update();

    const card = query(page.root, '[data-testid="image-cost-confirm"]');
    expect(document.activeElement).toBe(buttonByText(card, 'Cancelar'));
    expect(page.api.generateImage).toHaveBeenCalledTimes(1);

    buttonByText(card, 'Gerar por até ~2,5 pts').click();
    await page.update();

    const [conversationId, request] = required(page.api.generateImage.mock.calls[1]);
    expect(conversationId).toBe('c9');
    expect(request).toMatchObject({ prompt: 'Um gato laranja', retryOf: 'u9' });
    expect(document.activeElement).toBe(box(page.root));
  });

  it('no cartão da nova tentativa, "Enviar como texto" responde em texto pela mesma descrição', async () => {
    const page = await failedImage();
    buttonByText(alertOf(page.root), 'Tentar de novo').click();
    await page.update();

    buttonByText(
      query(page.root, '[data-testid="image-cost-confirm"]'),
      'Enviar como texto',
    ).click();
    await page.update();

    const [, request] = required(page.api.sendMessage.mock.calls[0]);
    expect(request).toMatchObject({ content: 'Um gato laranja', retryOf: 'u9' });
  });

  it('"Tentar de novo" no Free com grátis gera direto pela mesma descrição', async () => {
    const page = await failedImage(FREE, 'free');

    buttonByText(alertOf(page.root), 'Tentar de novo').click();
    await page.update();

    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    const [, request] = required(page.api.generateImage.mock.calls[1]);
    expect(request).toMatchObject({ prompt: 'Um gato laranja', retryOf: 'u9' });
  });

  describe('a nova tentativa paga não vaza para outra conversa (revisão do Prumo)', () => {
    /** Abre o cartão da nova tentativa paga e sai dele trocando de conversa. */
    async function leaveRetry(page: Page, leave: () => Promise<void>) {
      buttonByText(alertOf(page.root), 'Tentar de novo').click();
      await page.update();
      expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).not.toBeNull();
      await leave();
      expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    }

    /** Envio pago comum, pela sugestão: sem cartão de confirmação. */
    async function paidSend(page: Page) {
      await typeDraft(page, CLEAR);
      required(suggestion(page.root)).click();
      await page.update();
      await send(page);
      return required(page.api.generateImage.mock.calls[1]);
    }

    it('trocar de conversa: o próximo envio pago vai com o prompt dele, sem retryOf', async () => {
      const page = await failedImage();
      await leaveRetry(page, () => openConversation(page));

      const [conversationId, request] = await paidSend(page);

      expect(conversationId).toBe('c1');
      expect(request.prompt).toBe(CLEAR);
      expect(request.retryOf).toBeUndefined();
    });

    it('Novo chat: o próximo envio pago vai com o prompt dele, sem retryOf', async () => {
      const page = await failedImage();
      await leaveRetry(page, async () => {
        buttonByText(page.root, 'Novo chat').click();
        await page.update();
      });

      const [conversationId, request] = await paidSend(page);

      expect(conversationId).toBeNull();
      expect(request.prompt).toBe(CLEAR);
      expect(request.retryOf).toBeUndefined();
    });

    it('envio comum pela sugestão descarta a nova tentativa pendente', async () => {
      const page = await failedImage();
      buttonByText(alertOf(page.root), 'Tentar de novo').click();
      await page.update();

      const [, request] = await paidSend(page);

      expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
      expect(request.prompt).toBe(CLEAR);
      expect(request.retryOf).toBeUndefined();
    });
  });

  it('sem saldo para a imagem, "Tentar de novo" fica aria-disabled com o motivo; o texto segue ativo', async () => {
    const page = await failedImage();
    page.data.balance$.next(1_000_000);
    await page.update();

    const alert = alertOf(page.root);
    const retry = buttonByText(alert, 'Tentar de novo');
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    const reason = query(page.root, `#${required(retry.getAttribute('aria-describedby'))}`);
    // O texto já aprovado do aviso de saldo curto da imagem (#126), não um novo.
    expect(text(reason)).toBe(
      'Saldo insuficiente para gerar uma imagem (até ~2,5 pts; você tem 1 ponto). Recarregue para gerar.',
    );
    expect(buttonByText(alert, 'Responder em texto').getAttribute('aria-disabled')).toBeNull();

    retry.click();
    await page.update();
    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    expect(page.api.generateImage).toHaveBeenCalledTimes(1);
  });

  it('nova tentativa recusada antes do start: os botões voltam com o erro novo', async () => {
    const page = await failedImage(FREE, 'free');
    page.api.generateImage.mockRejectedValueOnce(
      new ApiRequestError('SERVICE_BUSY', 'Serviço ocupado. Tente de novo.', 503),
    );

    buttonByText(alertOf(page.root), 'Tentar de novo').click();
    await page.update();

    expect(page.api.generateImage).toHaveBeenCalledTimes(2);
    const alert = alertOf(page.root);
    expect([...alert.querySelectorAll('button')].map((b) => text(b))).toEqual([
      'Responder em texto',
      'Tentar de novo',
    ]);
  });

  it('"Responder em texto" recusado antes do start: os botões voltam', async () => {
    const page = await failedImage();
    page.api.sendMessage.mockRejectedValueOnce(
      new ApiRequestError('SERVICE_BUSY', 'Serviço ocupado. Tente de novo.', 503),
    );

    buttonByText(alertOf(page.root), 'Responder em texto').click();
    await page.update();

    expect(alertOf(page.root).querySelectorAll('button')).toHaveLength(2);
  });

  it('nova tentativa que já não vale (409 MESSAGE_NOT_RETRYABLE): sem botões', async () => {
    const page = await failedImage(FREE, 'free');
    page.api.generateImage.mockRejectedValueOnce(
      new ApiRequestError('MESSAGE_NOT_RETRYABLE', 'Essa mensagem já foi respondida.', 409),
    );

    buttonByText(alertOf(page.root), 'Tentar de novo').click();
    await page.update();

    expect(alertOf(page.root).querySelectorAll('button')).toHaveLength(0);
  });

  it('recusa antes do start não tem ação: a descrição volta ao campo e o foco fica nele', async () => {
    const page = await render();
    page.api.generateImage.mockRejectedValue(
      new ApiRequestError('IMAGE_GENERATION_UNAVAILABLE', 'Indisponível.', 503),
    );
    toggle(page.root).click();
    await page.update();
    await typeDraft(page, 'Um gato laranja');
    await send(page);

    expect(alertOf(page.root).querySelectorAll('button')).toHaveLength(0);
    expect(box(page.root).value).toBe('Um gato laranja');
    expect(document.activeElement).toBe(box(page.root));
  });
});
