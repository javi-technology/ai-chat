import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  BillingStatus,
  CatalogResponse,
  GenerateImageRequest,
  ImageGeneration,
  ImageIntentRequest,
  ImageIntentResponse,
  SendMessageRequest,
  StreamEvent,
} from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import { ChatData, type ChatMessageView } from '../../core/chat/chat-data';
import { ImageEncoder, type EncodedImage } from '../../core/chat/image-encoder';
import { buttonByText, query, required } from '../../../testing/dom';
import { FakeAuthGateway, settle } from '../../../testing/fake-auth-gateway';
import { FakeChatData } from '../../../testing/fake-chat-data';
import { OBJECT_URLS } from './chat-image/chat-image';
import { ChatPage } from './chat-page';

/**
 * Intenção de gerar imagem no prompt (#152): chip detectado no compositor,
 * cartão de cobrança paga acima dele e cartão de desambiguação na conversa.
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

type IntentFn = (
  conversationId: string | null,
  request: ImageIntentRequest,
) => Promise<ImageIntentResponse>;

function fakeApi() {
  return {
    catalog: vi.fn(() => Promise.resolve(CATALOG)),
    renameConversation: vi.fn(() => Promise.resolve()),
    deleteConversation: vi.fn(() => Promise.resolve()),
    sendMessage: vi.fn<SendFn>(() => Promise.resolve()),
    generateImage: vi.fn<GenerateFn>(() => Promise.resolve()),
    createImageIntent: vi.fn<IntentFn>(() =>
      Promise.resolve({ conversationId: 'c-new', intentId: 'i-new' }),
    ),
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

/** Abre a conversa `c1` com as mensagens dadas (como vêm do Firestore). */
async function openConversation(page: Page, messages: ChatMessageView[]): Promise<void> {
  page.data.conversations$.next([{ id: 'c1', title: 'Praia', updatedAt: null }]);
  await page.update();
  buttonByText(page.root, 'Praia').click();
  await page.update();
  required(page.data.messages$.get('c1')).next(messages);
  await page.update();
}

const PENDING_CARD: ChatMessageView = {
  id: 'i1',
  role: 'user',
  content: AMBIGUOUS,
  status: 'complete',
  intent: 'pending',
};

describe('ChatPage: chip "Gerar imagem" detectado no prompt (#152)', () => {
  it('pedido claro liga o chip com o custo e anuncia; texto sem pedido o desliga', async () => {
    const page = await render();

    await typeDraft(page, CLEAR);

    expect(chip(page.root)).not.toBeNull();
    expect(toggle(page.root).getAttribute('aria-pressed')).toBe('true');
    expect(text(query(page.root, '[data-testid="image-cost"]'))).toContain('até ~2,5 pts');
    expect(announcer(page.root)).toBe(
      'Modo imagem ativado pelo texto. Use o ✕ para enviar como texto.',
    );

    await typeDraft(page, 'Explique a fotossíntese');
    expect(chip(page.root)).toBeNull();
    expect(toggle(page.root).getAttribute('aria-pressed')).toBe('false');
  });

  it('o anúncio do chip ligado pelo texto sai uma vez em role="status", sem repetir enquanto digita', async () => {
    const page = await render();
    const region = query(page.root, '[data-testid="image-announcer"]');
    expect(region.getAttribute('role')).toBe('status');

    await typeDraft(page, CLEAR);
    expect(announcer(page.root)).toBe(
      'Modo imagem ativado pelo texto. Use o ✕ para enviar como texto.',
    );
    await typeDraft(page, `${CLEAR} com capacete`);
    expect(announcer(page.root)).toBe(
      'Modo imagem ativado pelo texto. Use o ✕ para enviar como texto.',
    );

    // O chip desliga e volta enquanto a pessoa digita: não anuncia de novo.
    await typeDraft(page, 'Explique');
    await typeDraft(page, CLEAR);
    expect(chip(page.root)).not.toBeNull();
    expect(announcer(page.root)).toBe('');

    // Campo limpo (ou enviado): o próximo pedido anuncia de novo.
    await typeDraft(page, '');
    await typeDraft(page, CLEAR);
    expect(announcer(page.root)).toBe(
      'Modo imagem ativado pelo texto. Use o ✕ para enviar como texto.',
    );
  });

  it('o ✕ recusa até o campo ser limpo; depois, o pedido claro liga de novo', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);

    query(page.root, 'button[aria-label="Sair de Gerar imagem"]').click();
    await page.update();
    expect(chip(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));

    await typeDraft(page, `${CLEAR} com capacete`);
    expect(chip(page.root)).toBeNull();

    await typeDraft(page, '');
    await typeDraft(page, CLEAR);
    expect(chip(page.root)).not.toBeNull();
  });

  it('a recusa vale até o envio: enviado como texto, o próximo pedido claro liga o chip', async () => {
    const page = await render();
    await typeDraft(page, CLEAR);
    query(page.root, 'button[aria-label="Sair de Gerar imagem"]').click();
    await page.update();

    await send(page);
    expect(page.api.sendMessage).toHaveBeenCalledTimes(1);
    expect(page.api.generateImage).not.toHaveBeenCalled();

    await typeDraft(page, CLEAR);
    expect(chip(page.root)).not.toBeNull();
  });

  it('com imagem anexada, o pedido claro não liga o chip', async () => {
    const page = await render();
    await attach(page);

    await typeDraft(page, CLEAR);

    expect(chip(page.root)).toBeNull();
  });

  it('sem geração disponível (sem modelo, saldo curto ou pausa total), não liga o chip', async () => {
    for (const options of [
      { generation: null },
      { generation: PAID, balance: 1_000_000 },
      {
        generation: PAID,
        pause: { scope: 'all' as const, resumesAt: '2026-12-28T03:00:00.000Z' },
      },
    ]) {
      TestBed.resetTestingModule();
      const page = await render(options.generation, {
        ...(options.balance === undefined ? {} : { balance: options.balance }),
        ...(options.pause ? { pause: options.pause } : {}),
      });
      await typeDraft(page, CLEAR);
      expect(chip(page.root)).toBeNull();
    }
  });

  it('na pausa do nível 1 (#132), o Free com saldo pago vê o chip só com o custo, sem contagem', async () => {
    const page = await render(FREE, {
      planId: 'free',
      balance: 10_000_000,
      pause: { scope: 'free', paidBalance: true, resumesAt: '2026-12-28T03:00:00.000Z' },
    });

    await typeDraft(page, CLEAR);

    const cost = text(query(page.root, '[data-testid="image-cost"]'));
    expect(cost).toContain('até ~2,5 pts');
    expect(cost).not.toContain('grátis');
    // Sai do saldo pago: o envio pede a confirmação da cobrança.
    await send(page);
    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).not.toBeNull();
  });

  it('a faísca liga o modo e, pago, gera direto, sem cartão de confirmação', async () => {
    const page = await render();
    toggle(page.root).click();
    await page.update();
    await typeDraft(page, 'Um gato laranja');

    await send(page);

    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    expect(page.api.generateImage).toHaveBeenCalledTimes(1);
  });

  it('a faísca ligada segue ligada mesmo com texto sem pedido de imagem', async () => {
    const page = await render();
    toggle(page.root).click();
    await page.update();

    await typeDraft(page, 'Um gato laranja');
    await typeDraft(page, CLEAR);
    await typeDraft(page, 'Explique');

    expect(chip(page.root)).not.toBeNull();
  });

  it('no Free com a grátis do dia, o pedido detectado gera direto', async () => {
    const page = await render(FREE, { planId: 'free', balance: 0 });
    await typeDraft(page, CLEAR);

    await send(page);

    expect(page.root.querySelector('[data-testid="image-cost-confirm"]')).toBeNull();
    const [, request] = required(page.api.generateImage.mock.calls[0]);
    expect(request.prompt).toBe(CLEAR);
  });
});

describe('ChatPage: cartão de cobrança paga (#152)', () => {
  function card(root: HTMLElement): HTMLElement | null {
    return root.querySelector('[data-testid="image-cost-confirm"]');
  }

  async function openCard() {
    const page = await render();
    await typeDraft(page, CLEAR);
    await send(page);
    return page;
  }

  it('pedido detectado e pago: o Enviar abre o cartão, foco em Cancelar, nada é enviado', async () => {
    const page = await openCard();

    const shown = required(card(page.root));
    expect(text(shown)).toContain('Esta imagem usa seu saldo');
    const buttons = [...shown.querySelectorAll('button')].map((b) => text(b));
    expect(buttons).toEqual(['Gerar por até ~2,5 pts', 'Enviar como texto', 'Cancelar']);
    expect(document.activeElement).toBe(buttonByText(shown, 'Cancelar'));
    expect(shown.getAttribute('role')).toBe('group');
    expect(shown.getAttribute('aria-labelledby')).toBeTruthy();
    expect(page.api.generateImage).not.toHaveBeenCalled();
    expect(page.api.sendMessage).not.toHaveBeenCalled();
    expect(box(page.root).value).toBe(CLEAR);
    // Não é modal: o campo segue editável.
    expect(box(page.root).disabled).toBe(false);
    for (const button of shown.querySelectorAll('button')) {
      expect(button.className).toContain('min-h-11');
    }
  });

  it('"Gerar por até ~X pts" gera a imagem e devolve o foco ao campo', async () => {
    const page = await openCard();

    buttonByText(required(card(page.root)), 'Gerar por até ~2,5 pts').click();
    await page.update();

    const [, request] = required(page.api.generateImage.mock.calls[0]);
    expect(request.prompt).toBe(CLEAR);
    expect(card(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
  });

  it('"Enviar como texto" envia como texto, recusa o chip e devolve o foco', async () => {
    const page = await openCard();

    buttonByText(required(card(page.root)), 'Enviar como texto').click();
    await page.update();

    const [, request] = required(page.api.sendMessage.mock.calls[0]);
    expect(request.content).toBe(CLEAR);
    expect(request.intentId).toBeUndefined();
    expect(page.api.generateImage).not.toHaveBeenCalled();
    expect(page.api.createImageIntent).not.toHaveBeenCalled();
    expect(card(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
  });

  it('Cancelar fecha sem enviar e deixa texto e chip; Esc faz o mesmo', async () => {
    const page = await openCard();

    buttonByText(required(card(page.root)), 'Cancelar').click();
    await page.update();

    expect(card(page.root)).toBeNull();
    expect(box(page.root).value).toBe(CLEAR);
    expect(chip(page.root)).not.toBeNull();
    expect(document.activeElement).toBe(box(page.root));

    await send(page);
    const reopened = required(card(page.root));
    reopened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await page.update();
    expect(card(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
    expect(page.api.generateImage).not.toHaveBeenCalled();
    expect(page.api.sendMessage).not.toHaveBeenCalled();
  });

  it('apagar o texto fecha o cartão', async () => {
    const page = await openCard();

    await typeDraft(page, '');

    expect(card(page.root)).toBeNull();
  });
});

describe('ChatPage: cartão de desambiguação (#152)', () => {
  function intentCard(root: HTMLElement): HTMLElement | null {
    return root.querySelector('[data-testid="image-intent-card"]');
  }

  it('prompt ambíguo: o envio grava o cartão em vez de mandar ao modelo', async () => {
    const page = await render();
    await typeDraft(page, AMBIGUOUS);
    expect(chip(page.root)).toBeNull();

    await send(page);

    expect(page.api.sendMessage).not.toHaveBeenCalled();
    expect(page.api.generateImage).not.toHaveBeenCalled();
    const [conversationId, request] = required(page.api.createImageIntent.mock.calls[0]);
    expect(conversationId).toBeNull();
    expect(request.prompt).toBe(AMBIGUOUS);
    expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(request.images).toBeUndefined();
    expect(box(page.root).value).toBe('');
    // O chat novo passa a mostrar a conversa criada com o cartão.
    expect(page.data.messages$.has('c-new')).toBe(true);
  });

  it('com imagem anexada, o prompt ambíguo grava o cartão com a imagem', async () => {
    const page = await render();
    await attach(page);
    await typeDraft(page, AMBIGUOUS);

    await send(page);

    const [, request] = required(page.api.createImageIntent.mock.calls[0]);
    expect(request.images).toEqual([
      { dataUrl: ENCODED.dataUrl, width: ENCODED.width, height: ENCODED.height },
    ]);
  });

  it('com a geração bloqueada (saldo curto), o prompt ambíguo vai direto como texto', async () => {
    const page = await render(PAID, { balance: 1_000_000 });
    await typeDraft(page, AMBIGUOUS);

    await send(page);

    expect(page.api.createImageIntent).not.toHaveBeenCalled();
    expect(page.api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('falha ao gravar o cartão devolve o texto ao campo com o erro', async () => {
    const page = await render();
    page.api.createImageIntent.mockRejectedValue(
      new ApiRequestError('RATE_LIMITED', 'Muitas mensagens. Aguarde.', 429),
    );
    await typeDraft(page, AMBIGUOUS);

    await send(page);

    expect(box(page.root).value).toBe(AMBIGUOUS);
    expect(text(page.root)).toContain('Muitas mensagens. Aguarde.');
  });

  it('o cartão pendente (do Firestore, vale ao recarregar e em outro dispositivo) mostra prompt e as duas opções, sem padrão', async () => {
    const page = await render();

    await openConversation(page, [PENDING_CARD]);

    const card = required(intentCard(page.root));
    expect(text(page.root)).toContain(AMBIGUOUS);
    expect(text(card)).toContain('Você quer uma imagem ou uma resposta em texto?');
    const buttons = [...card.querySelectorAll('button')];
    expect(buttons.map((b) => text(b))).toEqual([
      'Gerar imagem · até ~2,5 pts',
      'Responder em texto',
    ]);
    expect(buttons[0]?.getAttribute('aria-label')).toBe('Gerar imagem · até ~2,5 pts');
    for (const button of buttons) {
      expect(button.className).toContain('min-h-11');
      expect(button.className).not.toContain('bg-primary ');
    }
    expect(buttons.some((b) => b === document.activeElement)).toBe(false);
    expect(liveRegion(card)).toBe(true);
  });

  it('no Free com a grátis do dia, o botão traz a contagem', async () => {
    const page = await render(FREE, { planId: 'free', balance: 0 });

    await openConversation(page, [PENDING_CARD]);

    expect(text(required(intentCard(page.root)))).toContain('Gerar imagem · 4 grátis hoje');
  });

  it('"Gerar imagem" gera pelo cartão, esconde o cartão e leva o foco ao campo', async () => {
    const page = await render();
    // A geração segue em andamento: o anúncio fica.
    page.api.generateImage.mockReturnValue(new Promise<void>(() => undefined));
    await openConversation(page, [PENDING_CARD]);
    const button = buttonByText(required(intentCard(page.root)), 'Gerar imagem · até ~2,5 pts');
    button.focus();

    button.click();
    await page.update();

    const [conversationId, request] = required(page.api.generateImage.mock.calls[0]);
    expect(conversationId).toBe('c1');
    expect(request).toMatchObject({ prompt: AMBIGUOUS, intentId: 'i1' });
    expect(intentCard(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
    expect(announcer(page.root)).toBe('Gerando imagem');
  });

  it('"Responder em texto" envia o prompt pelo cartão, sem reenviar a imagem', async () => {
    const page = await render();
    await openConversation(page, [
      { ...PENDING_CARD, attachments: [{ id: 'a1', width: 10, height: 10 }] },
    ]);

    buttonByText(required(intentCard(page.root)), 'Responder em texto').click();
    await page.update();

    const [conversationId, request] = required(page.api.sendMessage.mock.calls[0]);
    expect(conversationId).toBe('c1');
    expect(request).toMatchObject({ content: AMBIGUOUS, intentId: 'i1', modelId: 'm1' });
    expect(request.images).toBeUndefined();
    expect(intentCard(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
  });

  it('falha da geração depois do start: "A imagem não foi gerada e nada foi cobrado."', async () => {
    const page = await render();
    page.api.generateImage.mockImplementation((_id, _request, onEvent) => {
      onEvent({
        type: 'start',
        conversationId: 'c1',
        userMessageId: 'u2',
        assistantMessageId: 'a2',
      });
      onEvent({
        type: 'error',
        code: 'IMAGE_GENERATION_UNAVAILABLE',
        message: 'A geração de imagem está indisponível no momento. Tente de novo mais tarde.',
      });
      return Promise.resolve();
    });
    await openConversation(page, [PENDING_CARD]);

    buttonByText(required(intentCard(page.root)), 'Gerar imagem · até ~2,5 pts').click();
    await page.update();

    const alert = query(page.root, '[data-testid="chat-error"]');
    expect(text(alert).startsWith('A imagem não foi gerada e nada foi cobrado.')).toBe(true);
  });

  it('escolha recusada (já respondida em outro dispositivo) mostra o erro', async () => {
    const page = await render();
    page.api.generateImage.mockRejectedValue(
      new ApiRequestError(
        'IMAGE_INTENT_NOT_PENDING',
        'Essa pergunta já foi respondida ou descartada. Envie a mensagem de novo.',
        409,
      ),
    );
    await openConversation(page, [PENDING_CARD]);

    buttonByText(required(intentCard(page.root)), 'Gerar imagem · até ~2,5 pts').click();
    await page.update();

    expect(text(page.root)).toContain('Essa pergunta já foi respondida ou descartada.');
    expect(box(page.root).value).toBe('');
  });

  it('cartão escolhido em outro dispositivo some, e o foco que estava nele vai ao campo', async () => {
    const page = await render();
    await openConversation(page, [PENDING_CARD]);
    buttonByText(required(intentCard(page.root)), 'Responder em texto').focus();

    required(page.data.messages$.get('c1')).next([]);
    await page.update();

    expect(intentCard(page.root)).toBeNull();
    expect(document.activeElement).toBe(box(page.root));
  });

  it('geração bloqueada depois (saldo caiu): "Gerar imagem" fica aria-disabled com o motivo', async () => {
    const page = await render(PAID, { balance: 1_000_000 });
    await openConversation(page, [PENDING_CARD]);

    const card = required(intentCard(page.root));
    const generate = buttonByText(card, 'Gerar imagem · até ~2,5 pts');
    expect(generate.getAttribute('aria-disabled')).toBe('true');
    const reasonId = required(generate.getAttribute('aria-describedby'));
    expect(text(required(card.querySelector(`#${reasonId}`)))).toContain(
      'Saldo insuficiente para gerar uma imagem',
    );

    generate.click();
    await page.update();
    expect(page.api.generateImage).not.toHaveBeenCalled();
    expect(buttonByText(card, 'Responder em texto').getAttribute('aria-disabled')).toBeNull();
  });

  it('pausa que começa com o cartão aberto também desativa "Gerar imagem"', async () => {
    const page = await render(PAID, {
      pause: { scope: 'all', resumesAt: '2026-12-28T03:00:00.000Z' },
    });
    await openConversation(page, [PENDING_CARD]);

    const generate = buttonByText(required(intentCard(page.root)), 'Gerar imagem · até ~2,5 pts');
    expect(generate.getAttribute('aria-disabled')).toBe('true');
    // O motivo é o texto já aprovado da faixa da pausa (#132), não um novo.
    const reason = query(page.root, `#${required(generate.getAttribute('aria-describedby'))}`);
    expect(text(reason)).toBe(text(query(page.root, '[data-testid="service-pause"]')));
  });

  it('grátis do dia esgotadas no Free: o motivo é o texto aprovado do aviso da imagem (#151)', async () => {
    const gone: ImageGeneration = { ...PAID, dailyFree: { remaining: 0, limit: 5 } };
    const page = await render(gone, { planId: 'free', balance: 1_000_000 });
    await openConversation(page, [PENDING_CARD]);

    const card = required(intentCard(page.root));
    const generate = buttonByText(card, 'Gerar imagem · até ~2,5 pts');
    const reason = query(page.root, `#${required(generate.getAttribute('aria-describedby'))}`);
    expect(text(reason)).toBe(
      'As 5 imagens grátis de hoje acabaram. Uma nova custa até ~2,5 pts e você tem 1 ponto. ' +
        'As grátis voltam à meia-noite (horário de Brasília). Faça uma recarga para continuar.',
    );
  });
});

/** O elemento fica numa região que o leitor de tela anuncia. */
function liveRegion(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const role = node.getAttribute('role');
    if (node.hasAttribute('aria-live') || role === 'status' || role === 'log') return true;
  }
  return false;
}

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

    /** Envio pago comum, pelo chip detectado e confirmado no cartão. */
    async function paidSend(page: Page) {
      await typeDraft(page, CLEAR);
      await send(page);
      buttonByText(
        query(page.root, '[data-testid="image-cost-confirm"]'),
        'Gerar por até ~2,5 pts',
      ).click();
      await page.update();
      return required(page.api.generateImage.mock.calls[1]);
    }

    it('trocar de conversa: o próximo envio pago vai com o prompt dele, sem retryOf', async () => {
      const page = await failedImage();
      await leaveRetry(page, () => openConversation(page, []));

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

    it('envio comum que abre o cartão descarta a nova tentativa pendente', async () => {
      const page = await failedImage();
      buttonByText(alertOf(page.root), 'Tentar de novo').click();
      await page.update();

      const [, request] = await paidSend(page);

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
