import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import type { StreamEvent } from '@ai-chat/shared';
import { ApiRequestError } from '../api/account-api';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';
import { CHAT_FETCH, ChatApi } from './chat-api';

const CATALOG = {
  planId: 'free',
  balance: { availableMicropoints: 0, nextExpiration: null },
  tiers: [
    {
      tier: 'basic',
      available: true,
      models: [
        {
          id: 'm1',
          name: 'Modelo 1',
          indicativeMicropoints: 350_000,
          contextTokens: 8000,
          acceptsImages: false,
        },
      ],
    },
  ],
};

function setup(fetchFn: typeof fetch = vi.fn<typeof fetch>()) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      {
        provide: APP_ENVIRONMENT,
        useValue: { apiBaseUrl: 'https://api.test', firebase: {}, useEmulators: false },
      },
      { provide: AuthGateway, useValue: { idToken: () => Promise.resolve('id-token') } },
      { provide: CHAT_FETCH, useValue: fetchFn },
    ],
  });
  return { api: TestBed.inject(ChatApi), http: TestBed.inject(HttpTestingController) };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe('ChatApi (REST)', () => {
  it('busca o catálogo com o ID token', async () => {
    const { api, http } = setup();
    const result = api.catalog();
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/catalog');
    expect(req.request.headers.get('Authorization')).toBe('Bearer id-token');
    req.flush(CATALOG);
    expect(await result).toEqual(CATALOG);
  });

  it('renomeia e apaga conversas', async () => {
    const { api, http } = setup();

    const renamed = api.renameConversation('c1', 'Bolos');
    await flushMicrotasks();
    const patch = http.expectOne('https://api.test/conversations/c1');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ title: 'Bolos' });
    patch.flush({ id: 'c1', title: 'Bolos' });
    await renamed;

    const deleted = api.deleteConversation('c1');
    await flushMicrotasks();
    const del = http.expectOne('https://api.test/conversations/c1');
    expect(del.request.method).toBe('DELETE');
    del.flush(null, { status: 204, statusText: 'No Content' });
    await deleted;
  });

  it('converte o erro da API em ApiRequestError com a mensagem em pt-BR', async () => {
    const { api, http } = setup();
    const result = api.deleteConversation('c9');
    await flushMicrotasks();
    http
      .expectOne('https://api.test/conversations/c9')
      .flush(
        { code: 'CONVERSATION_NOT_FOUND', message: 'Conversa não encontrada.' },
        { status: 404, statusText: 'Not Found' },
      );
    await expect(result).rejects.toMatchObject({
      code: 'CONVERSATION_NOT_FOUND',
      message: 'Conversa não encontrada.',
    });
  });
});

describe('ChatApi.sendMessage', () => {
  const REQUEST = {
    requestId: '0b6f8a52-3c1d-4e0f-9a7b-2d5c6e7f8a9b',
    modelId: 'm1',
    content: 'Olá',
  };

  it('faz POST com o token e repassa os eventos do stream na ordem', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          streamOf(
            'data: {"type":"start","conversationId":"c1","userMessageId":"u","assistantMessageId":"a"}\n\n',
            'data: {"type":"delta","text":"Oi"}\n\ndata: {"type":"do',
            'ne","emptyResponse":false}\n\n',
          ),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
    const { api } = setup(fetchFn);
    const events: StreamEvent[] = [];
    const controller = new AbortController();

    await api.sendMessage('c1', REQUEST, (event) => events.push(event), controller.signal);

    expect(events.map((e) => e.type)).toEqual(['start', 'delta', 'done']);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://api.test/conversations/c1/messages');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(controller.signal);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer id-token');
    expect(JSON.parse(init?.body as string)).toEqual(REQUEST);
  });

  it('sem conversa (chat novo), envia para /messages', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(streamOf('data: {"type":"done","emptyResponse":false}\n\n'), { status: 200 }),
      );
    const { api } = setup(fetchFn);

    await api.sendMessage(null, REQUEST, () => undefined, new AbortController().signal);

    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.test/messages');
  });

  it('erro antes do stream vira ApiRequestError com os detalhes (alternativas do 402)', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          code: 'INSUFFICIENT_BALANCE',
          message: 'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
          alternativeModels: ['m0'],
          topupAvailable: false,
        },
        { status: 402 },
      ),
    );
    const { api } = setup(fetchFn);

    const failure: unknown = await api
      .sendMessage('c1', REQUEST, () => undefined, new AbortController().signal)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(ApiRequestError);
    expect(failure).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      status: 402,
      details: { alternativeModels: ['m0'] },
    });
  });

  it('5xx e falha de rede viram mensagem genérica de indisponibilidade', async () => {
    const down = setup(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ code: 'MODEL_UNAVAILABLE', message: 'x' }, { status: 503 }),
        ),
    );
    await expect(
      down.api.sendMessage('c1', REQUEST, () => undefined, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE', status: 503 });

    TestBed.resetTestingModule();
    const offline = setup(vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')));
    await expect(
      offline.api.sendMessage('c1', REQUEST, () => undefined, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('cancelamento pelo usuário resolve sem erro', async () => {
    const controller = new AbortController();
    const fetchFn = vi.fn<typeof fetch>((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    });
    const { api } = setup(fetchFn);

    const sending = api.sendMessage('c1', REQUEST, () => undefined, controller.signal);
    controller.abort();

    await expect(sending).resolves.toBeUndefined();
  });
});
