import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { CatalogResponse, ServicePause } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import { ChatData } from '../../core/chat/chat-data';
import { buttonByText, query } from '../../../testing/dom';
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
    onePerConversation: false,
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
  free: `O uso grátis do plano Free atingiu o limite de hoje e volta ${BACK}`,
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

async function render(initial: ServicePause | null) {
  const data = new FakeChatData();
  const api = {
    catalog: vi.fn(() => Promise.resolve<CatalogResponse>({ ...CATALOG, pause: initial })),
    sendMessage: vi.fn(() => Promise.resolve()),
    generateImage: vi.fn(() => Promise.resolve()),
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
  await settle(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { root, api, fixture, update: () => settle(fixture) };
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
      expect(banner(root)).not.toMatch(/US\$|gasto|saldo|OpenRouter/i);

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
