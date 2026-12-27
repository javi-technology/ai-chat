import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { CatalogResponse, ServicePause, StreamEvent } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import { ChatData } from '../../core/chat/chat-data';
import { buttonByText, query, required } from '../../../testing/dom';
import { FakeAuthGateway, settle } from '../../../testing/fake-auth-gateway';
import { FakeChatData } from '../../../testing/fake-chat-data';
import { ChatPage } from './chat-page';

/** Faixa e bloqueio do limite diário global (#132). */
const CATALOG: CatalogResponse = {
  planId: 'plus',
  balance: { availableMicropoints: 10_000_000, nextExpiration: null },
  freeModels: null,
  imageGeneration: {
    indicativeMicropoints: 1_500_000,
    worstCaseMicropoints: 2_500_000,
    dailyFree: null,
  },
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

const HOUR = 3_600_000;

const BACK =
  'à meia-noite (horário de Brasília). ' +
  'Seu texto fica no campo enquanto esta página estiver aberta.';
const TEXTS = {
  free:
    'O uso grátis do plano Free atingiu o limite de hoje e volta à meia-noite (horário de Brasília). ' +
    'Com saldo pago você continua usando. ' +
    'Seu texto fica no campo enquanto esta página estiver aberta.',
  all: `O javi-chat atingiu o limite de uso de hoje e volta a funcionar ${BACK}`,
};

function pause(scope: ServicePause['scope'], inMs = HOUR): ServicePause {
  return { scope, resumesAt: new Date(Date.now() + inMs).toISOString() };
}

function pausedError(scope: ServicePause['scope']): ApiRequestError {
  return new ApiRequestError('SERVICE_PAUSED', 'Pausado.', 429, {
    ...pause(scope),
    retryAfterSeconds: 3600,
  });
}

async function render(initial: ServicePause | null, base: Partial<CatalogResponse> = {}) {
  const data = new FakeChatData();
  const api = {
    catalog: vi.fn(() => Promise.resolve<CatalogResponse>({ ...CATALOG, ...base, pause: initial })),
    sendMessage: vi.fn<ChatApi['sendMessage']>(() => Promise.resolve()),
    generateImage: vi.fn<ChatApi['generateImage']>(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ChatData, useValue: data },
      { provide: ChatApi, useValue: api },
      { provide: BillingApi, useValue: { status: () => Promise.reject(new Error('offline')) } },
    ],
  });
  const fixture = TestBed.createComponent(ChatPage);
  await settle(fixture);
  data.balance$.next(10_000_000);
  data.paidBalance$.next(4_000_000);
  await settle(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { root, api, data, fixture, update: () => settle(fixture) };
}

const box = (root: HTMLElement) => query(root, 'textarea') as HTMLTextAreaElement;
const send = (root: HTMLElement) => buttonByText(root, 'Enviar');
const toggle = (root: HTMLElement) => query(root, '[data-testid="image-mode"]');

function type(root: HTMLElement, text: string): void {
  box(root).value = text;
  box(root).dispatchEvent(new Event('input'));
}

function pressEnter(root: HTMLElement): void {
  box(root).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
}

function banner(root: HTMLElement): string | null {
  const element = root.querySelector('[data-testid="service-pause"]');
  return element?.textContent.replace(/\s+/g, ' ').trim() ?? null;
}

describe('ChatPage: limite diário global (#132)', () => {
  it('sem pausa, não há faixa', async () => {
    const { root } = await render(null);
    expect(banner(root)).toBeNull();
  });

  it.each(['free', 'all'] as const)(
    'pausa %s: a faixa diz quando volta, o texto fica no campo e nada é enviado',
    async (scope) => {
      const { root, api, update } = await render(pause(scope));
      expect(banner(root)).toBe(TEXTS[scope]);
      expect(banner(root)).not.toMatch(/US\$|gasto|OpenRouter/i);

      type(root, 'Minha pergunta');
      await update();
      expect(send(root).getAttribute('aria-disabled')).toBe('true');
      pressEnter(root);
      await update();
      expect(api.sendMessage).not.toHaveBeenCalled();
      expect(box(root).value).toBe('Minha pergunta');
      expect(toggle(root).getAttribute('aria-disabled')).toBe('true');
    },
  );

  it('com a pausa, "Gerar imagem" não liga e aponta para a faixa, sem segundo aviso', async () => {
    const { root, update } = await render(pause('free'));
    const button = toggle(root);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Gerar imagem (pausado até a meia-noite)');
    expect(button.getAttribute('aria-describedby')).toBe(
      query(root, '[data-testid="service-pause"]').id,
    );
    button.click();
    await update();
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('[data-testid="image-notice"]')).toBeNull();
  });

  it('a região live já existe vazia, e o corte no envio troca o texto dentro dela', async () => {
    const { root, api, update } = await render(null);
    const region = query(root, '[data-testid="service-pause-region"]');
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent.trim()).toBe('');

    api.sendMessage.mockRejectedValue(pausedError('all'));
    type(root, 'Minha pergunta');
    await update();
    send(root).click();
    await update();

    expect(query(root, '[data-testid="service-pause-region"]')).toBe(region);
    expect(region.contains(query(root, '[data-testid="service-pause"]'))).toBe(true);
    expect(region.textContent.replace(/\s+/g, ' ').trim()).toBe(TEXTS.all);
  });

  it('Enviar na pausa: aria-disabled, focável, ligado à faixa, e o clique não envia', async () => {
    const { root, api, update } = await render(pause('all'));
    type(root, 'Minha pergunta');
    await update();
    const button = send(root);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-describedby')).toBe(
      query(root, '[data-testid="service-pause"]').id,
    );
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    await update();
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(box(root).value).toBe('Minha pergunta');
  });

  it('sem pausa, o Enviar segue com o disabled comum', async () => {
    const { root } = await render(null);
    expect(send(root).disabled).toBe(true);
    expect(send(root).getAttribute('aria-disabled')).toBeNull();
    expect(send(root).getAttribute('aria-describedby')).toBeNull();
  });

  it('Enter na pausa anuncia o motivo, e de novo a cada tentativa', async () => {
    const { root, api, update } = await render(pause('free'));
    const announcer = query(root, '[data-testid="pause-announcer"]');
    expect(announcer.getAttribute('role')).toBe('status');
    expect(announcer.textContent.trim()).toBe('');
    type(root, 'Minha pergunta');
    await update();

    for (let attempt = 0; attempt < 2; attempt++) {
      pressEnter(root);
      await update();
      // Esvazia antes: o mesmo texto não seria lido de novo.
      expect(announcer.textContent.trim()).toBe('');
      await vi.waitFor(async () => {
        await update();
        expect(announcer.textContent.trim()).toBe(TEXTS.free);
      });
    }
    expect(query(root, '[data-testid="pause-announcer"]')).toBe(announcer);
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(box(root).value).toBe('Minha pergunta');
  });

  it('corte no envio: a faixa aparece e o texto volta ao campo, sem erro em vermelho', async () => {
    const { root, api, update } = await render(null);
    api.sendMessage.mockRejectedValue(pausedError('all'));
    type(root, 'Minha pergunta');
    await update();
    send(root).click();
    await update();

    expect(banner(root)).toContain('O javi-chat atingiu o limite de uso de hoje');
    expect(box(root).value).toBe('Minha pergunta');
    expect(send(root).getAttribute('aria-disabled')).toBe('true');
    expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
    expect(query(root, '[data-testid="chat-notice"]').textContent).toContain(
      'Sua mensagem voltou para o campo.',
    );
  });

  it('corte na geração de imagem: a descrição volta ao campo com o modo ligado e bloqueado', async () => {
    const { root, api, update } = await render(null);
    api.generateImage.mockRejectedValue(pausedError('all'));
    toggle(root).click();
    type(root, 'Um gato');
    await update();
    send(root).click();
    await update();

    expect(banner(root)).toContain('O javi-chat atingiu o limite de uso de hoje');
    expect(box(root).value).toBe('Um gato');
    expect(toggle(root).getAttribute('aria-pressed')).toBe('true');
    expect(send(root).getAttribute('aria-disabled')).toBe('true');
    expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
  });

  describe('franquia do Free parada, com saldo pago', () => {
    const FREE_PAUSED: ServicePause = { ...pause('free'), paidBalance: true };
    const INFO =
      'A franquia grátis do plano Free atingiu o limite de hoje e volta à meia-noite (horário de Brasília). ' +
      'Seu saldo pago continua funcionando.';
    const IMAGE = required(CATALOG.imageGeneration);
    const FREE: Partial<CatalogResponse> = {
      planId: 'free',
      imageGeneration: { ...IMAGE, dailyFree: { remaining: 5, limit: 5 } },
    };
    const FREE_PAID: Partial<CatalogResponse> = {
      planId: 'free',
      imageGeneration: { ...IMAGE, dailyFree: null },
    };
    const START: Extract<StreamEvent, { type: 'start' }> = {
      type: 'start',
      conversationId: 'c1',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      pause: FREE_PAUSED,
    };
    const flat = (element: Element) => element.textContent.replace(/\s+/g, ' ').trim();
    const balanceText = (root: HTMLElement) => flat(query(root, '[data-testid="balance"]'));

    it('avisa na região live e o Enviar segue habilitado', async () => {
      const { root, api, update } = await render(FREE_PAUSED, FREE_PAID);
      const region = query(root, '[data-testid="service-pause-region"]');
      expect(flat(region)).toBe(INFO);

      type(root, 'Minha pergunta');
      await update();
      expect(send(root).disabled).toBe(false);
      expect(send(root).getAttribute('aria-disabled')).toBeNull();
      expect(send(root).getAttribute('aria-describedby')).toBeNull();
      send(root).click();
      await update();
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('anuncia uma vez só: enviar e receber o mesmo aviso não mexem na região', async () => {
      const { root, api, update } = await render(FREE_PAUSED, FREE_PAID);
      const region = query(root, '[data-testid="service-pause-region"]');
      const changes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => changes.push(...records));
      observer.observe(region, { childList: true, characterData: true, subtree: true });
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({ ...START, pause: { ...FREE_PAUSED } });
        return Promise.resolve();
      });
      type(root, 'Minha pergunta');
      await update();
      pressEnter(root);
      await update();
      changes.push(...observer.takeRecords());
      observer.disconnect();

      expect(api.sendMessage).toHaveBeenCalledTimes(1);
      expect(changes).toEqual([]);
      expect(flat(query(root, '[data-testid="pause-announcer"]'))).toBe('');
    });

    it('página aberta antes do corte: o start traz o aviso e o saldo passa a ser o pago', async () => {
      const { root, api, update } = await render(null, FREE);
      expect(balanceText(root)).toContain('10 pontos');
      api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent(START);
        return Promise.resolve();
      });
      type(root, 'Minha pergunta');
      await update();
      send(root).click();
      await update();

      expect(banner(root)).toBe(INFO);
      expect(balanceText(root)).toContain('4 pontos');
      expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem');
    });

    it('o saldo mostrado é só o pago, também na pausa sem saldo; no plano pago, é o total', async () => {
      expect(balanceText((await render(FREE_PAUSED, FREE_PAID)).root)).toContain('4 pontos');
      TestBed.resetTestingModule();
      expect(balanceText((await render(pause('free'), FREE)).root)).toContain('4 pontos');
      TestBed.resetTestingModule();
      expect(balanceText((await render(pause('all'))).root)).toContain('10 pontos');
    });

    it('a imagem mostra o custo real e o pedido diz que não foi anunciada como grátis', async () => {
      const { root, api, update } = await render(FREE_PAUSED, FREE_PAID);
      expect(toggle(root).getAttribute('aria-label')).toBe('Gerar imagem');
      expect(toggle(root).getAttribute('aria-disabled')).toBeNull();
      toggle(root).click();
      type(root, 'Um gato');
      await update();
      expect(flat(query(root, '[data-testid="image-cost"]'))).toBe(
        'até ~2,5 pts por imagem · saldo 4 pts',
      );
      send(root).click();
      await update();
      expect(required(api.generateImage.mock.calls[0])[1]).toMatchObject({ announcedFree: false });
    });

    it('imagem anunciada como grátis e recusada: descrição no campo, custo real e nada cobrado', async () => {
      const { root, api, update } = await render(null, FREE);
      api.generateImage.mockRejectedValue(
        new ApiRequestError('SERVICE_PAUSED', 'x', 429, { ...FREE_PAUSED, retryAfterSeconds: 60 }),
      );
      toggle(root).click();
      type(root, 'Um gato');
      await update();
      expect(flat(query(root, '[data-testid="image-cost"]'))).toContain('5 imagens grátis hoje');
      send(root).click();
      await update();

      expect(required(api.generateImage.mock.calls[0])[1]).toMatchObject({ announcedFree: true });
      expect(box(root).value).toBe('Um gato');
      expect(toggle(root).getAttribute('aria-pressed')).toBe('true');
      expect(banner(root)).toBe(INFO);
      // Na pausa do nível 1, sem contagem de grátis (#151): só o custo real.
      expect(flat(query(root, '[data-testid="image-cost"]'))).toBe(
        'até ~2,5 pts por imagem · saldo 4 pts',
      );
      expect(toggle(root).getAttribute('aria-label')).not.toContain('grátis');
      expect(flat(query(root, '[data-testid="chat-notice"]'))).toContain(
        'A imagem não foi gerada e nada foi cobrado.',
      );
      expect(root.querySelector('[data-testid="chat-error"]')).toBeNull();
      expect(send(root).disabled).toBe(false);

      // Gerar de novo é a escolha de pagar.
      send(root).click();
      await update();
      expect(required(api.generateImage.mock.calls[1])[1]).toMatchObject({ announcedFree: false });
    });

    it('corte sem saldo pago com o modo imagem ligado: a faixa bloqueia e o grátis some', async () => {
      const { root, api, update } = await render(null, FREE);
      api.generateImage.mockRejectedValue(pausedError('free'));
      toggle(root).click();
      type(root, 'Um gato');
      await update();
      send(root).click();
      await update();

      expect(banner(root)).toBe(TEXTS.free);
      expect(box(root).value).toBe('Um gato');
      expect(send(root).getAttribute('aria-disabled')).toBe('true');
      expect(flat(root)).not.toContain('grátis hoje');
    });

    it('402 do saldo pago com o catálogo velho: explica e recarrega, para o aviso e o saldo', async () => {
      const { root, api, update } = await render(null, FREE);
      api.catalog.mockResolvedValue({ ...CATALOG, ...FREE_PAID, pause: FREE_PAUSED });
      api.sendMessage.mockRejectedValue(
        new ApiRequestError('INSUFFICIENT_BALANCE', 'x', 402, {
          alternativeModels: [],
          topupAvailable: false,
          paidOnly: true,
        }),
      );
      type(root, 'Minha pergunta');
      await update();
      send(root).click();
      await update();

      expect(flat(query(root, '[data-testid="chat-error"]'))).toContain(
        'Seu saldo pago não cobre esta mensagem.',
      );
      expect(box(root).value).toBe('Minha pergunta');
      expect(banner(root)).toBe(INFO);
      expect(balanceText(root)).toContain('4 pontos');
    });

    const CHARGED =
      'Esta resposta foi cobrada do seu saldo pago, porque a franquia grátis do plano Free atingiu o limite de hoje.';
    const charged = (root: HTMLElement) =>
      Array.from(root.querySelectorAll('[data-testid="paid-notice"]')).map(flat);

    async function ask(
      page: Awaited<ReturnType<typeof render>>,
      id: string,
      events: StreamEvent[],
    ): Promise<void> {
      page.api.sendMessage.mockImplementation((_id, _request, onEvent) => {
        onEvent({ ...START, userMessageId: `u${id}`, assistantMessageId: `a${id}` });
        for (const event of events) onEvent(event);
        return Promise.resolve();
      });
      type(page.root, 'Minha pergunta');
      await page.update();
      send(page.root).click();
      await page.update();
    }
    const DONE: StreamEvent = { type: 'done', emptyResponse: false };
    const REPLY: StreamEvent[] = [{ type: 'delta', text: 'Olá' }, DONE];

    it('página aberta antes do corte: a resposta diz que saiu do saldo pago, abaixo do texto', async () => {
      const page = await render(null, FREE);
      await ask(page, '1', REPLY);

      expect(charged(page.root)).toEqual([CHARGED]);
      const notice = query(page.root, '[data-testid="paid-notice"]');
      const text = required(
        required(notice.closest('article')).querySelector('[data-testid="message-text"]'),
      );
      expect(text.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // O log é a região viva; um papel próprio anunciaria duas vezes.
      expect(notice.hasAttribute('role')).toBe(false);

      // Continua na mensagem gravada, e a seguinte, já com a faixa à vista, não repete.
      required(page.data.messages$.get('c1')).next([
        { id: 'u1', role: 'user', content: 'Minha pergunta', status: 'complete' },
        { id: 'a1', role: 'assistant', content: 'Olá', status: 'complete' },
      ]);
      await page.update();
      expect(charged(page.root)).toEqual([CHARGED]);
      await ask(page, '2', REPLY);
      expect(charged(page.root)).toEqual([CHARGED]);
    });

    it('com a faixa já à vista no envio, a resposta não repete o aviso', async () => {
      const page = await render(FREE_PAUSED, FREE_PAID);
      await ask(page, '1', REPLY);
      expect(charged(page.root)).toEqual([]);
    });

    it('resposta vazia (estornada) ou com erro não diz que foi cobrada', async () => {
      const empty = await render(null, FREE);
      await ask(empty, '1', [{ type: 'done', emptyResponse: true }]);
      expect(charged(empty.root)).toEqual([]);
      TestBed.resetTestingModule();
      const failed = await render(null, FREE);
      await ask(failed, '1', [{ type: 'error', code: 'MODEL_UNAVAILABLE', message: 'x' }]);
      expect(charged(failed.root)).toEqual([]);
    });

    it('o aviso da imagem recusada entra numa região role="status" que já existia', async () => {
      const { root, api, update } = await render(null, FREE);
      const region = query(root, '[data-testid="chat-notice-region"]');
      expect(region.getAttribute('role')).toBe('status');
      expect(flat(region)).toBe('');
      api.generateImage.mockRejectedValue(
        new ApiRequestError('SERVICE_PAUSED', 'x', 429, { ...FREE_PAUSED, retryAfterSeconds: 60 }),
      );
      toggle(root).click();
      type(root, 'Um gato');
      await update();
      send(root).click();
      await update();
      expect(query(root, '[data-testid="chat-notice-region"]')).toBe(region);
      expect(flat(region)).toContain('A imagem não foi gerada e nada foi cobrado.');
    });

    it('o saldo pago acaba: a faixa passa a dizer que o uso parou e bloqueia', async () => {
      const { root, api, update } = await render(FREE_PAUSED, FREE_PAID);
      api.sendMessage.mockRejectedValue(pausedError('free'));
      type(root, 'Minha pergunta');
      await update();
      send(root).click();
      await update();
      expect(banner(root)).toBe(TEXTS.free);
      expect(send(root).getAttribute('aria-disabled')).toBe('true');
    });
  });

  describe('volta', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('à meia-noite, confere o catálogo sozinho, tira a faixa e mantém o texto', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const rendering = render(pause('all'));
      await vi.advanceTimersByTimeAsync(20);
      const { root, api, fixture } = await rendering;
      type(root, 'Minha pergunta');
      api.catalog.mockResolvedValue({ ...CATALOG, pause: null });

      await vi.advanceTimersByTimeAsync(HOUR - 60_000);
      expect(api.catalog).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      fixture.detectChanges();

      expect(api.catalog).toHaveBeenCalledTimes(2);
      expect(banner(root)).toBeNull();
      expect(box(root).value).toBe('Minha pergunta');
      expect(send(root).disabled).toBe(false);
      expect(send(root).getAttribute('aria-disabled')).toBeNull();
      expect(query(root, '[data-testid="service-pause-region"]').textContent.trim()).toBe('');
    });

    it('relógio adiantado ou falha de rede: tenta de novo, sem disparar em sequência', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const past = pause('all', -1000);
      const rendering = render(past);
      await vi.advanceTimersByTimeAsync(20);
      const { root, api, fixture } = await rendering;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(api.catalog).toHaveBeenCalledTimes(1);

      api.catalog.mockRejectedValueOnce(new Error('offline'));
      await vi.advanceTimersByTimeAsync(60_000);
      const calls = api.catalog.mock.calls.length;
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(calls).toBeLessThanOrEqual(3);

      api.catalog.mockResolvedValue({ ...CATALOG, pause: null });
      await vi.advanceTimersByTimeAsync(120_000);
      fixture.detectChanges();
      expect(banner(root)).toBeNull();
    });

    it('voltar para a aba durante a pausa confere de novo; sem pausa, não', async () => {
      const paused = await render(pause('all'));
      paused.api.catalog.mockResolvedValue({ ...CATALOG, pause: null });
      document.dispatchEvent(new Event('visibilitychange'));
      await paused.update();
      expect(banner(paused.root)).toBeNull();
      expect(paused.api.catalog).toHaveBeenCalledTimes(2);

      document.dispatchEvent(new Event('visibilitychange'));
      await paused.update();
      expect(paused.api.catalog).toHaveBeenCalledTimes(2);
    });
  });
});
