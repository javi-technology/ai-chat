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
  freeModels: null,
  imageGeneration: null,
  pause: null,
  models: [
    {
      id: 'm1',
      brand: 'gpt',
      indicativeMicropoints: 350_000,
      contextTokens: 8000,
      acceptsImages: false,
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

describe('ChatApi.createImageIntent (#152)', () => {
  it('grava o cartão na conversa ou no chat novo e devolve os ids', async () => {
    const { api, http } = setup();
    const body = { requestId: 'r1', prompt: 'foto de um gato' };

    const inConversation = api.createImageIntent('c1', body);
    await flushMicrotasks();
    const req = http.expectOne('https://api.test/conversations/c1/image-intents');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual(body);
    req.flush({ conversationId: 'c1', intentId: 'i1' });
    expect(await inConversation).toEqual({ conversationId: 'c1', intentId: 'i1' });

    const fresh = api.createImageIntent(null, body);
    await flushMicrotasks();
    http
      .expectOne('https://api.test/image-intents')
      .flush({ conversationId: 'c2', intentId: 'i2' });
    expect(await fresh).toEqual({ conversationId: 'c2', intentId: 'i2' });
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

describe('ChatApi.generateImage (#126)', () => {
  const REQUEST = { requestId: '0b6f8a52-3c1d-4e0f-9a7b-2d5c6e7f8a9b', prompt: 'Um gato' };
  const DONE =
    'data: {"type":"done","emptyResponse":false,"image":{"attachmentId":"att1","dailyFree":true}}\n\n';

  it('na conversa, faz POST em /conversations/:id/images e repassa start e done com a imagem', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          streamOf(
            'data: {"type":"start","conversationId":"c1","userMessageId":"u","assistantMessageId":"a"}\n\n',
            DONE,
          ),
          { status: 200 },
        ),
      );
    const { api } = setup(fetchFn);
    const events: StreamEvent[] = [];
    const controller = new AbortController();

    await api.generateImage('c1', REQUEST, (event) => events.push(event), controller.signal);

    expect(events).toEqual([
      { type: 'start', conversationId: 'c1', userMessageId: 'u', assistantMessageId: 'a' },
      { type: 'done', emptyResponse: false, image: { attachmentId: 'att1', dailyFree: true } },
    ]);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://api.test/conversations/c1/images');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(controller.signal);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer id-token');
    expect(JSON.parse(init?.body as string)).toEqual(REQUEST);
  });

  it('chat novo vai para /images; recusa antes do stream vira ApiRequestError', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          code: 'IMAGE_LIMIT_PER_CONVERSATION',
          message: 'No plano Free, cada conversa gera uma imagem.',
        },
        { status: 409 },
      ),
    );
    const { api } = setup(fetchFn);

    await expect(
      api.generateImage(null, REQUEST, () => undefined, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'IMAGE_LIMIT_PER_CONVERSATION', status: 409 });
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.test/images');
  });
});

describe('ChatApi.generatedImage (#126)', () => {
  it('baixa a imagem com o token e usa o nome do Content-Disposition', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Disposition': 'attachment; filename="javi-chat-imagem-20261220-1200.png"',
        },
      }),
    );
    const { api } = setup(fetchFn);

    const image = await api.generatedImage('c1', 'a/1');

    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.test/conversations/c1/images/a%2F1');
    expect(new Headers(fetchFn.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer id-token',
    );
    expect(image.fileName).toBe('javi-chat-imagem-20261220-1200.png');
    expect(image.blob.type).toBe('image/png');
    expect(new Uint8Array(await image.blob.arrayBuffer())).toEqual(bytes);
  });

  it('sem nome no cabeçalho, gera o nome pelo tipo; erro vira ApiRequestError', async () => {
    const ok = setup(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/webp' } }),
        ),
    );
    expect((await ok.api.generatedImage('c1', 'a1')).fileName).toMatch(
      /^javi-chat-imagem-\d{8}-\d{4}\.webp$/,
    );

    TestBed.resetTestingModule();
    const missing = setup(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json(
            { code: 'IMAGE_NOT_FOUND', message: 'Imagem não encontrada.' },
            { status: 404 },
          ),
        ),
    );
    await expect(missing.api.generatedImage('c1', 'a1')).rejects.toMatchObject({
      code: 'IMAGE_NOT_FOUND',
      status: 404,
    });
  });
});
