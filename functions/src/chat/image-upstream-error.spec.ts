import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { readWallet } from '../billing/credits';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { jpegDataUrl, testImage } from '../testing/images';
import { sseResponse } from '../testing/openrouter';
import { fakeClassifier, seedSafetyConfig } from '../testing/safety';

/**
 * Falha da OpenRouter logo no início, com imagem no contexto (#104), nos dois
 * caminhos que a produção precisa distinguir.
 *
 * - Recusa na abertura (`!response.ok`): JSON de erro e nada gravado.
 * - HTTP 200 com erro no primeiro evento, sem `id`: a conversa fica gravada e
 *   a resposta ganha `status: 'error'` ("Resposta não entregue." na web). É o
 *   caso do `requestId` da issue.
 *
 * Nos dois, o log traz o motivo numa lista fechada de campos.
 *
 * O erro simulado ecoa de propósito o texto, a imagem e a chave, para provar
 * que nada disso chega ao log. Nenhum teste chama a OpenRouter real.
 */
const db = testDb();
const NOW = new Date('2026-12-16T01:34:00Z');
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const HAIKU = 'anthropic/claude-haiku-5.5';
const TEXT = 'TEXTO-PRIVADO-DO-USUARIO';
const IMAGE = testImage(jpegDataUrl(256));
/** Dados privados com formato de código ou de nome: só uma lista fechada os barra. */
const WELL_FORMED_SECRETS = {
  code: 5511999990000,
  metadata: { error_type: 'cpf_12345678900', provider_name: 'Maria Souza' },
};
/** A chave que o `chatApp` injeta. */
const API_KEY = 'sk-test';

const LEAKY_ERROR = {
  code: 400,
  message: `Could not process image: ${TEXT} ${IMAGE.dataUrl} Bearer ${API_KEY}`,
  metadata: {
    error_type: 'invalid_image',
    provider_name: 'Google',
    flagged_input: TEXT,
    raw: IMAGE.dataUrl,
  },
};

const LOG_METHODS = ['debug', 'info', 'log', 'warn', 'error', 'write'] as const;

function captureLogs() {
  const spies = LOG_METHODS.map((method) =>
    vi.spyOn(logger, method).mockImplementation(() => undefined),
  );
  return () => spies.flatMap((spy) => spy.mock.calls as unknown[][]);
}

function expectNoPrivateData(logs: unknown[][]): void {
  const text = JSON.stringify(logs);
  expect(text).not.toContain(TEXT);
  expect(text).not.toContain('data:image');
  expect(text).not.toContain(IMAGE.dataUrl.slice(-40));
  expect(text).not.toContain(API_KEY);
}

// O emulador é dividido entre os arquivos: sem isto, o modelo com o slug real do
// Haiku confundiria o `seed-emulator.spec.ts`, que busca por `openrouterId`.
const seededModels: string[] = [];
afterEach(async () => {
  await Promise.all(seededModels.splice(0).map((id) => db.doc(`models/${id}`).delete()));
});

/** Assinante Plus com o Haiku 5.5 (faixa Básico, com visão) e uma conversa vazia. */
async function setup() {
  const modelId = await seedChat(db, {
    plan: PLAN,
    model: testModel({ openrouterId: HAIKU, inputModalities: ['text', 'image', 'file'] }),
  });
  seededModels.push(modelId);
  await db.doc('plans/plus').set({ ...PLAN, models: { claude: modelId } });
  await seedSafetyConfig(db);
  const user = await chatUser(db, 'plus');
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { modelId, ...user, conversationId: conversation.id, requestId: randomUUID() };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

/** Envia a imagem com a OpenRouter respondendo `upstream`. */
async function sendImage(ctx: Ctx, upstream: Response) {
  const openRouter = vi.fn<typeof fetch>().mockResolvedValue(upstream);
  const classifier = fakeClassifier([]);
  const app = chatApp(db, {
    fetch: openRouter,
    safetyFetch: classifier.fetch,
    now: () => NOW,
  });
  const response = await request(app)
    .post(`/conversations/${ctx.conversationId}/messages`)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: ctx.requestId, modelId: ctx.modelId, content: TEXT, images: [IMAGE] });
  // A imagem foi mesmo enviada ao Haiku: o erro é do caminho com imagem.
  expect(openRouter).toHaveBeenCalledOnce();
  const sent = openRouter.mock.calls[0]?.[1]?.body as string;
  expect(JSON.parse(sent)).toMatchObject({
    model: HAIKU,
    provider: { zdr: true, data_collection: 'deny' },
    reasoning: { enabled: false },
  });
  expect(sent).toContain(IMAGE.dataUrl);
  return { response, classifier };
}

async function messages(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc) => doc.data());
}

async function expectReleasedWithoutCharge({ uid, requestId }: Ctx): Promise<void> {
  const reservation = await db.doc(`reservations/${uid}_${requestId}`).get();
  expect(reservation.get('status')).toBe('released');
  expect(reservation.get('generationId') ?? null).toBeNull();
  expect((await db.doc(`users/${uid}/ledger/${requestId}_usage`).get()).exists).toBe(false);
  expect((await readWallet(db, uid)).heldMicropoints).toBe(0);
}

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

describe('imagem com erro da OpenRouter no início (#104)', () => {
  it.each([400, 404, 503])(
    'HTTP %i na abertura: libera sem cobrar, não grava mensagem e não vaza no log',
    async (status) => {
      const logs = captureLogs();
      const ctx = await setup();

      const { response, classifier } = await sendImage(
        ctx,
        new Response(JSON.stringify({ error: LEAKY_ERROR }), { status }),
      );

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
      // Sem mensagem gravada, a web não tem onde mostrar "Resposta não entregue.".
      expect(await messages(ctx.conversationId)).toEqual([]);
      await expectReleasedWithoutCharge(ctx);
      expect(classifier.fetch).not.toHaveBeenCalled();
      expect(logs()).toContainEqual([
        'openrouter.upstream_error',
        {
          requestId: ctx.requestId,
          phase: 'open',
          status,
          model: HAIKU,
          provider: 'Google',
          errorCode: 400,
          errorType: 'invalid_image',
        },
      ]);
      expectNoPrivateData(logs());
    },
  );

  it('HTTP 200 com erro no primeiro evento: resposta com status error, reserva liberada sem cobrar e log sem vazamento', async () => {
    const logs = captureLogs();
    const ctx = await setup();

    const { response, classifier } = await sendImage(
      ctx,
      sseResponse([': OPENROUTER PROCESSING', { error: LEAKY_ERROR }]),
    );

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).map((event) => event.type)).toEqual(['start', 'error']);
    expect(parseEvents(response.text).at(-1)).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(response.text).not.toContain('Could not process image');
    expect(await messages(ctx.conversationId)).toMatchObject([
      { role: 'user', status: 'complete' },
      { role: 'assistant', status: 'error', content: '', servedModel: null },
    ]);
    await expectReleasedWithoutCharge(ctx);
    // Mesmo com imagem no contexto, resposta que falhou não vai ao classificador.
    expect(classifier.fetch).not.toHaveBeenCalled();
    expect(logs()).toContainEqual([
      'chat.released_without_generation',
      { requestId: ctx.requestId },
    ]);
    expect(logs()).toContainEqual([
      'openrouter.upstream_error',
      {
        requestId: ctx.requestId,
        phase: 'stream',
        status: 200,
        model: HAIKU,
        provider: 'Google',
        errorCode: 400,
        errorType: 'invalid_image',
      },
    ]);
    expectNoPrivateData(logs());
  });

  it.each([
    ['HTTP 400', 'open', 400],
    ['HTTP 503', 'open', 503],
    ['erro SSE em HTTP 200', 'stream', 200],
  ] as const)(
    '%s com dado privado bem formado no código, tipo e provedor: nada dele no log',
    async (_name, phase, status) => {
      const logs = captureLogs();
      const ctx = await setup();
      const upstream =
        phase === 'open'
          ? new Response(JSON.stringify({ error: WELL_FORMED_SECRETS }), { status })
          : sseResponse([{ error: WELL_FORMED_SECRETS }]);

      await sendImage(ctx, upstream);

      expect(logs()).toContainEqual([
        'openrouter.upstream_error',
        {
          requestId: ctx.requestId,
          phase,
          status,
          model: HAIKU,
          provider: 'other',
          errorCode: 'other',
          errorType: 'other',
        },
      ]);
      const text = JSON.stringify(logs());
      for (const secret of ['5511999990000', 'cpf_12345678900', 'Maria Souza']) {
        expect(text).not.toContain(secret);
      }
    },
  );

  it('conexão cortada durante o stream: loga nome e código, sem a mensagem do erro', async () => {
    const logs = captureLogs();
    const ctx = await setup();
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(Object.assign(new TypeError(LEAKY_ERROR.message), { code: 'ECONNRESET' }));
      },
    });

    const { response } = await sendImage(ctx, new Response(broken, { status: 200 }));

    expect(parseEvents(response.text).at(-1)).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expectReleasedWithoutCharge(ctx);
    expect(logs()).toContainEqual([
      'chat.stream_failed',
      { requestId: ctx.requestId, errorName: 'TypeError', errorCode: 'ECONNRESET' },
    ]);
    expectNoPrivateData(logs());
  });
});
