import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { BROWSER_UA, chatApp, chatUser, seedChat } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';

// Só a gravação do generationId é controlada pelo teste; o resto é o real.
const record = vi.hoisted(() => ({
  impl: null as null | (() => Promise<void>),
}));
vi.mock('../billing/reconciliation', async (importOriginal) => {
  const original = await importOriginal<typeof import('../billing/reconciliation')>();
  return {
    ...original,
    recordGenerationId: vi.fn((...args: Parameters<typeof original.recordGenerationId>) =>
      record.impl ? record.impl() : original.recordGenerationId(...args),
    ),
  };
});

const db = testDb();

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

async function setup() {
  const modelId = await seedChat(db);
  const user = await chatUser(db);
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { modelId, ...user, conversationId: conversation.id };
}

afterEach(() => {
  record.impl = null;
  vi.restoreAllMocks();
});

describe('gravação do generationId durante o stream', () => {
  it('não atrasa a leitura do stream, e o custo só fecha depois de gravar', async () => {
    const ctx = await setup();
    let finishRecord: () => void = () => undefined;
    record.impl = () =>
      new Promise<void>((resolve) => {
        finishRecord = resolve;
      });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(0.0000001)]));
    const server = chatApp(db, { fetch }).listen(0);
    const { port } = server.address() as AddressInfo;
    const requestId = randomUUID();

    try {
      const response = await globalThis.fetch(
        `http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
          },
          body: JSON.stringify({ requestId, modelId: ctx.modelId, content: 'Olá' }),
        },
      );
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      let text = '';
      const deadline = Date.now() + 2000;
      // A resposta é retida até a verificação (#57): só o `start` sai antes.
      while (!text.includes('"type":"start"')) {
        const timeout = new Promise<'timeout'>((resolve) =>
          setTimeout(
            () => {
              resolve('timeout');
            },
            Math.max(0, deadline - Date.now()),
          ),
        );
        const next = await Promise.race([reader.read(), timeout]);
        if (next === 'timeout' || next.done) break;
        text += decoder.decode(next.value, { stream: true });
      }

      expect(text).toContain('"type":"start"');
      expect(text).not.toContain('"type":"delta"');
      expect(text).not.toContain('"type":"done"');
      expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
        'open',
      );

      finishRecord();
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
      }
      expect(parseEvents(text).slice(-2)).toEqual([
        { type: 'delta', text: 'Oi' },
        { type: 'done', emptyResponse: false },
      ]);
      expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
        'settled',
      );
    } finally {
      finishRecord();
      server.close();
    }
  });

  it('falha ao gravar só loga o requestId e o stream segue até o fim', async () => {
    const ctx = await setup();
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    record.impl = () => Promise.reject(new Error('firestore indisponível'));
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(0.0000001)]));
    const requestId = randomUUID();

    const response = await request(chatApp(db, { fetch }))
      .post(`/conversations/${ctx.conversationId}/messages`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId, modelId: ctx.modelId, content: 'Olá' });

    const events = parseEvents(response.text);
    expect(events.filter((e) => e.type === 'delta')).toEqual([{ type: 'delta', text: 'Oi' }]);
    expect(events.at(-1)).toEqual({ type: 'done', emptyResponse: false });
    expect(error).toHaveBeenCalledWith('chat.generation_id_not_recorded', {
      requestId,
      errorName: 'Error',
      errorCode: null,
    });
    expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
      'settled',
    );
  });
});

describe('falha no meio do stream', () => {
  it('aborta a OpenRouter quando quem saiu não foi o cliente', async () => {
    const ctx = await setup();
    let signal: AbortSignal | null | undefined;
    const encoder = new TextEncoder();
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(contentChunk('Oi'))}\n\n`));
          controller.error(new Error('conexão caiu'));
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });

    const response = await request(chatApp(db, { fetch }))
      .post(`/conversations/${ctx.conversationId}/messages`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId: randomUUID(), modelId: ctx.modelId, content: 'Olá' });

    expect(parseEvents(response.text).at(-1)).toMatchObject({
      type: 'error',
      code: 'MODEL_UNAVAILABLE',
    });
    expect(signal?.aborted).toBe(true);
  });
});
