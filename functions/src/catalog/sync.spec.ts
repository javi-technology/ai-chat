import { WriteBatch, type DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { MODELS_TIMEOUT_MS } from '../openrouter/models';
import { testDb } from '../testing/firestore';
import { acceptsImages, generatesImages, readModel } from './catalog';
import { runModelSync, syncModels } from './sync';

const db = testDb();
const models = db.collection('models');

/** Documento curado como a operação o cria (campos editoriais + preço antigo). */
function curated(overrides: Record<string, unknown> = {}) {
  return {
    openrouterId: 'openai/gpt-4o-mini',
    name: 'GPT-4o mini',
    tier: 'basic',
    contextTokens: 64_000,
    promptNanoUsdPerMTokens: 100_000_000,
    completionNanoUsdPerMTokens: 400_000_000,
    ...overrides,
  };
}

/** Item no formato de `GET /api/v1/models` (preços em USD por token, como string). */
function item(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Nome da OpenRouter para ${id}`,
    context_length: 128_000,
    architecture: { input_modalities: ['text', 'image', 'file'] },
    pricing: { prompt: '0.00000015', completion: '0.0000006', image: '0.000217' },
    ...overrides,
  };
}

const ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Endereço pedido ao `fetch` simulado. */
function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

/** Slugs dos itens do catálogo simulado. */
function idsOf(data: readonly unknown[]): string[] {
  return data.flatMap((raw) => {
    const id = (raw as { id?: unknown }).id;
    return typeof id === 'string' ? [id] : [];
  });
}

/** OpenRouter simulada: o catálogo `data` e, por padrão, todos com endpoint ZDR (#125). */
function openrouter(...data: unknown[]) {
  return openrouterWith(data);
}

/**
 * OpenRouter simulada com a lista de ZDR à parte: os slugs com endpoint ZDR
 * ou a resposta (ou falha) do `GET /api/v1/endpoints/zdr`.
 */
function openrouterWith(
  data: readonly unknown[],
  zdr: readonly string[] | (() => Promise<Response>) = idsOf(data),
) {
  return vi.fn<typeof fetch>((url) => {
    if (urlOf(url) !== ZDR_URL) return Promise.resolve(json({ data }));
    if (typeof zdr === 'function') return zdr();
    return Promise.resolve(
      json({ data: zdr.map((id) => ({ model_id: id, provider_name: 'Google', status: 0 })) }),
    );
  });
}

async function snapshot(id: string): Promise<DocumentSnapshot> {
  return models.doc(id).get();
}

beforeEach(async () => {
  // O emulador é compartilhado e a sincronização varre a coleção inteira.
  await db.recursiveDelete(models);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('syncModels', () => {
  it('atualiza preço, contexto, inputModalities e imageNanoUsdPerImage do modelo curado', async () => {
    await models.doc('gpt-4o-mini').set(curated());

    const result = await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect(result).toMatchObject({ kind: 'synced', updated: 1 });
    expect((await snapshot('gpt-4o-mini')).data()).toEqual({
      ...curated(),
      contextTokens: 128_000,
      promptNanoUsdPerMTokens: 150_000_000,
      completionNanoUsdPerMTokens: 600_000_000,
      inputModalities: ['text', 'image', 'file'],
      imageNanoUsdPerImage: 217_000,
    });
    // O documento sincronizado continua válido no modelSchema e passa a aceitar imagem.
    const entry = await readModel(db, 'gpt-4o-mini');
    expect(acceptsImages(entry)).toBe(true);
    expect(entry.imageNanoUsdPerImage).toBe(217_000);
  });

  it('preserva os campos editoriais: name, tier, overrides e campos não sincronizados', async () => {
    const overrides = [
      {
        minPromptTokens: 200_000,
        promptNanoUsdPerMTokens: 300_000_000,
        completionNanoUsdPerMTokens: 1_200_000_000,
      },
    ];
    const editorial = { name: 'Nome editorial', tier: 'standard', overrides, nota: 'curadoria' };
    await models.doc('gpt-4o-mini').set(curated(editorial));

    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect((await snapshot('gpt-4o-mini')).data()).toMatchObject(editorial);
  });

  it.each([
    ['some', { prompt: '0.00000015', completion: '0.0000006' }],
    ['vira 0', { prompt: '0.00000015', completion: '0.0000006', image: '0' }],
  ])('remove imageNanoUsdPerImage quando pricing.image %s', async (_caso, pricing) => {
    await models.doc('gpt-4o-mini').set(curated({ imageNanoUsdPerImage: 217_000 }));

    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini', { pricing })) });

    expect((await snapshot('gpt-4o-mini')).data()).not.toHaveProperty('imageNanoUsdPerImage');
  });

  it('sincroniza outputModalities e o preço de saída de imagem do modelo de imagem (#126)', async () => {
    await models
      .doc('gemini-3-1-flash-lite-image')
      .set(curated({ openrouterId: 'google/gemini-3.1-flash-lite-image' }));

    await syncModels(db, {
      fetch: openrouter(
        item('google/gemini-3.1-flash-lite-image', {
          architecture: {
            input_modalities: ['image', 'text'],
            output_modalities: ['image', 'text'],
          },
          pricing: { prompt: '0.00000025', completion: '0.0000015', image_output: '0.00003' },
        }),
      ),
    });

    expect((await snapshot('gemini-3-1-flash-lite-image')).data()).toMatchObject({
      outputModalities: ['image', 'text'],
      imageOutputNanoUsdPerMTokens: 30_000_000_000,
    });
    const entry = await readModel(db, 'gemini-3-1-flash-lite-image');
    expect(generatesImages(entry)).toBe(true);
    expect(entry.imageOutputNanoUsdPerMTokens).toBe(30_000_000_000);
  });

  it('remove o preço de saída de imagem que sai da OpenRouter (#126)', async () => {
    await models
      .doc('gpt-4o-mini')
      .set(curated({ outputModalities: ['image'], imageOutputNanoUsdPerMTokens: 1 }));

    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    const data = (await snapshot('gpt-4o-mini')).data();
    expect(data).not.toHaveProperty('imageOutputNanoUsdPerMTokens');
    expect(data).not.toHaveProperty('outputModalities');
  });

  it('não cria modelo novo da OpenRouter: só registra no log', async () => {
    await models.doc('gpt-4o-mini').set(curated());

    const result = await syncModels(db, {
      fetch: openrouter(item('openai/gpt-4o-mini'), item('novo/modelo-b'), item('novo/modelo-a')),
    });

    expect((await models.get()).docs.map((d) => d.id)).toEqual(['gpt-4o-mini']);
    expect(result).toMatchObject({ kind: 'synced', uncurated: 2 });
    expect(logger.info).toHaveBeenCalledWith('catalog.sync_uncurated_models', {
      count: 2,
      openrouterIds: ['novo/modelo-a', 'novo/modelo-b'],
    });
  });

  it('oculta com o marcador da sincronização o modelo que sai da OpenRouter e o reexibe quando volta', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await models.doc('llama').set(curated({ openrouterId: 'meta-llama/llama-3.1-8b-instruct' }));

    const gone = await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect(gone).toMatchObject({ kind: 'synced', hidden: 1 });
    expect((await snapshot('llama')).data()).toMatchObject({ hidden: true, hiddenBySync: true });
    await expect(readModel(db, 'llama')).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });

    const back = await syncModels(db, {
      fetch: openrouter(item('openai/gpt-4o-mini'), item('meta-llama/llama-3.1-8b-instruct')),
    });

    expect(back).toMatchObject({ kind: 'synced', shown: 1 });
    const data = (await snapshot('llama')).data();
    expect(data).not.toHaveProperty('hidden');
    expect(data).not.toHaveProperty('hiddenBySync');
    expect((await readModel(db, 'llama')).id).toBe('llama');
  });

  it('nunca desfaz o hidden manual, com o modelo presente ou ausente na OpenRouter', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await models.doc('manual').set(curated({ openrouterId: 'x/manual', hidden: true }));

    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });
    // Ausente: continua oculto, sem ganhar o marcador (senão voltaria sozinho).
    expect((await snapshot('manual')).data()).toMatchObject({ hidden: true });
    expect((await snapshot('manual')).data()).not.toHaveProperty('hiddenBySync');

    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini'), item('x/manual')) });
    // Presente: o preço é atualizado, mas o modelo segue oculto.
    expect((await snapshot('manual')).data()).toMatchObject({
      hidden: true,
      promptNanoUsdPerMTokens: 150_000_000,
    });
  });

  it('deixa intacto o modelo curado cujo item veio inválido (não o trata como ausente)', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await models.doc('llama').set(curated({ openrouterId: 'meta-llama/llama-3.1-8b-instruct' }));
    const before = await snapshot('llama');

    const result = await syncModels(db, {
      fetch: openrouter(
        item('openai/gpt-4o-mini'),
        item('meta-llama/llama-3.1-8b-instruct', { pricing: { prompt: '-1', completion: '-1' } }),
      ),
    });

    expect(result).toMatchObject({ kind: 'synced', updated: 1, invalid: 1 });
    expect((await snapshot('llama')).updateTime).toEqual(before.updateTime);
    expect(logger.warn).toHaveBeenCalledWith('catalog.sync_invalid_model', { modelId: 'llama' });
  });

  it('não regrava documento sem mudança', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });
    const before = await snapshot('gpt-4o-mini');

    const result = await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect(result).toMatchObject({ kind: 'synced', updated: 0, unchanged: 1 });
    expect((await snapshot('gpt-4o-mini')).updateTime).toEqual(before.updateTime);
  });

  it('ignora documento sem openrouterId', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await models.doc('rascunho').set({ name: 'Sem slug' });

    await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect((await snapshot('rascunho')).data()).toEqual({ name: 'Sem slug' });
  });

  it('não consulta a OpenRouter quando não há modelo curado', async () => {
    const fakeFetch = openrouter(item('openai/gpt-4o-mini'));

    expect(await syncModels(db, { fetch: fakeFetch })).toMatchObject({ kind: 'synced' });
    expect(fakeFetch).not.toHaveBeenCalled();
    expect((await models.get()).empty).toBe(true);
  });

  describe('falha da API: não grava nada e mantém o catálogo intacto', () => {
    async function expectUntouched(run: () => Promise<unknown>, reason: string) {
      await models.doc('gpt-4o-mini').set(curated());
      await models.doc('llama').set(curated({ openrouterId: 'meta-llama/llama-3.1-8b-instruct' }));
      const before = await models.get();

      expect(await run()).toMatchObject({ kind: 'failed', reason });

      const after = await models.get();
      expect(after.docs.map((d) => [d.id, d.data(), d.updateTime])).toEqual(
        before.docs.map((d) => [d.id, d.data(), d.updateTime]),
      );
      expect(logger.error).toHaveBeenCalledWith(
        'catalog.sync_failed',
        expect.objectContaining({ reason }),
      );
    }

    it('HTTP fora de 2xx', async () => {
      const fakeFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('erro', { status: 503 }));
      await expectUntouched(() => syncModels(db, { fetch: fakeFetch }), 'http');
      expect(logger.error).toHaveBeenCalledWith('catalog.sync_failed', {
        reason: 'http',
        status: 503,
      });
    });

    it('falha de rede', async () => {
      const fakeFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
      await expectUntouched(() => syncModels(db, { fetch: fakeFetch }), 'network');
    });

    it('payload inválido', async () => {
      const fakeFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ models: [] }), { status: 200 }));
      await expectUntouched(() => syncModels(db, { fetch: fakeFetch }), 'invalid_payload');
    });

    it('payload sem nenhum dos modelos curados (lista vazia ou parcial)', async () => {
      await expectUntouched(
        () => syncModels(db, { fetch: openrouter(item('outro/modelo')) }),
        'missing_curated',
      );
    });

    it('timeout', async () => {
      let markCalled: (value?: unknown) => void = () => undefined;
      const called = new Promise((resolve) => {
        markCalled = resolve;
      });
      const hanging = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            markCalled();
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      );
      await expectUntouched(async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const pending = syncModels(db, { fetch: hanging });
        // A leitura do Firestore vem antes: o prazo só começa com a consulta.
        await called;
        await vi.advanceTimersByTimeAsync(MODELS_TIMEOUT_MS);
        return pending;
      }, 'timeout');
    });

    it('documento editado durante a sincronização: o lote inteiro é recusado', async () => {
      await models.doc('gpt-4o-mini').set(curated());
      await models.doc('llama').set(curated({ openrouterId: 'meta-llama/llama-3.1-8b-instruct' }));
      // A operação oculta o modelo à mão enquanto a consulta à OpenRouter está em curso.
      const fakeFetch = vi.fn<typeof fetch>(async () => {
        await models.doc('llama').update({ hidden: true });
        return new Response(
          JSON.stringify({
            data: [item('openai/gpt-4o-mini'), item('meta-llama/llama-3.1-8b-instruct')],
          }),
          { status: 200 },
        );
      });

      expect(await syncModels(db, { fetch: fakeFetch })).toMatchObject({
        kind: 'failed',
        reason: 'write_conflict',
      });
      expect((await snapshot('gpt-4o-mini')).data()).toEqual(curated());
      expect((await snapshot('llama')).data()).toMatchObject({
        hidden: true,
        promptNanoUsdPerMTokens: 100_000_000,
      });
    });
  });
});

describe('syncModels: endpoint ZDR (#125)', () => {
  const LITE = 'google/gemini-2.5-flash-lite';

  beforeEach(async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await models.doc('lite').set(curated({ openrouterId: LITE }));
  });

  it('consulta a lista de endpoints ZDR depois do catálogo', async () => {
    const fakeFetch = openrouter(item('openai/gpt-4o-mini'), item(LITE));

    await syncModels(db, { fetch: fakeFetch });

    expect(fakeFetch.mock.calls.map(([url]) => urlOf(url))).toEqual([
      'https://openrouter.ai/api/v1/models',
      ZDR_URL,
    ]);
  });

  it('oculta com o marcador da sincronização o modelo presente sem endpoint ZDR, e atualiza o preço', async () => {
    const result = await syncModels(db, {
      fetch: openrouterWith([item('openai/gpt-4o-mini'), item(LITE)], ['openai/gpt-4o-mini']),
    });

    expect(result).toMatchObject({ kind: 'synced', hidden: 1, zdr: 'checked' });
    expect((await snapshot('lite')).data()).toMatchObject({
      hidden: true,
      hiddenBySync: true,
      promptNanoUsdPerMTokens: 150_000_000,
    });
    await expect(readModel(db, 'lite')).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect((await snapshot('gpt-4o-mini')).data()).not.toHaveProperty('hidden');
    expect(logger.warn).toHaveBeenCalledWith('catalog.sync_without_zdr', {
      count: 1,
      modelIds: ['lite'],
    });
  });

  it('reexibe o modelo quando ele ganha endpoint ZDR', async () => {
    await models.doc('lite').update({ hidden: true, hiddenBySync: true });

    const result = await syncModels(db, {
      fetch: openrouter(item('openai/gpt-4o-mini'), item(LITE)),
    });

    expect(result).toMatchObject({ kind: 'synced', shown: 1 });
    const data = (await snapshot('lite')).data();
    expect(data).not.toHaveProperty('hidden');
    expect(data).not.toHaveProperty('hiddenBySync');
  });

  it('o hidden manual de modelo sem ZDR não ganha o marcador (não volta sozinho)', async () => {
    await models.doc('lite').update({ hidden: true });

    const result = await syncModels(db, {
      fetch: openrouterWith([item('openai/gpt-4o-mini'), item(LITE)], ['openai/gpt-4o-mini']),
    });

    expect(result).toMatchObject({ kind: 'synced', hidden: 0 });
    expect((await snapshot('lite')).data()).toMatchObject({ hidden: true });
    expect((await snapshot('lite')).data()).not.toHaveProperty('hiddenBySync');
  });

  describe('falha da consulta ZDR: sincroniza o resto e não mexe em nenhum hidden', () => {
    it.each([
      [
        'http',
        () => Promise.resolve(json({ error: 'fora' }, 503)),
        { reason: 'http', status: 503 },
      ],
      ['network', () => Promise.reject(new TypeError('fetch failed')), { reason: 'network' }],
      ['invalid_payload', () => Promise.resolve(json({ data: [] })), { reason: 'invalid_payload' }],
      [
        'missing_curated',
        () => Promise.resolve(json({ data: [{ model_id: 'outro/modelo' }] })),
        { reason: 'missing_curated' },
      ],
    ])('%s', async (_caso, zdr, logged) => {
      await models
        .doc('sumido')
        .set(curated({ openrouterId: 'x/sumido', hidden: true, hiddenBySync: true }));

      const result = await runModelSync(db, {
        fetch: openrouterWith([item('openai/gpt-4o-mini'), item(LITE), item('x/sumido')], zdr),
      });

      expect(result).toMatchObject({ kind: 'synced', hidden: 0, shown: 0, zdr: 'unavailable' });
      // Preço sincronizado normalmente.
      expect((await snapshot('lite')).get('promptNanoUsdPerMTokens')).toBe(150_000_000);
      // Visível segue visível; oculto pela sincronização segue oculto, mesmo de volta ao catálogo.
      expect((await snapshot('lite')).data()).not.toHaveProperty('hidden');
      expect((await snapshot('sumido')).data()).toMatchObject({ hidden: true, hiddenBySync: true });
      expect(logger.error).toHaveBeenCalledWith('catalog.sync_zdr_failed', logged);
    });
  });

  it('modelo que sai da OpenRouter é ocultado mesmo com a consulta ZDR fora', async () => {
    const result = await syncModels(db, {
      fetch: openrouterWith([item('openai/gpt-4o-mini')], () =>
        Promise.reject(new TypeError('fetch failed')),
      ),
    });

    expect(result).toMatchObject({ kind: 'synced', hidden: 1, zdr: 'unavailable' });
    expect((await snapshot('lite')).data()).toMatchObject({ hidden: true, hiddenBySync: true });
  });

  it('falha do catálogo não chega a consultar a lista de ZDR', async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 502 }));

    await syncModels(db, { fetch: fakeFetch });

    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });
});

describe('runModelSync', () => {
  it('conclui sem erro quando a sincronização dá certo', async () => {
    await models.doc('gpt-4o-mini').set(curated());

    await expect(
      runModelSync(db, { fetch: openrouter(item('openai/gpt-4o-mini')) }),
    ).resolves.toMatchObject({ kind: 'synced' });
  });

  it('lança na falha, para o agendador tentar de novo (sem detalhe sensível na mensagem)', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 502 }));

    await expect(runModelSync(db, { fetch: fakeFetch })).rejects.toThrow(
      'sincronizarModelos falhou: http.',
    );
  });
});

describe('syncModels: revisão do PR #88', () => {
  async function curatedState() {
    return (await models.get()).docs.map((d) => [d.id, d.data(), d.updateTime]);
  }

  it('falha com invalid_payload quando todos os curados vieram inválidos (nenhum válido)', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    await models.doc('llama').set(curated({ openrouterId: 'meta-llama/llama-3.1-8b-instruct' }));
    const before = await curatedState();

    const result = await syncModels(db, {
      fetch: openrouter(
        item('openai/gpt-4o-mini', { context_length: null }),
        item('meta-llama/llama-3.1-8b-instruct', { pricing: { prompt: '-1', completion: '-1' } }),
        item('outro/modelo'),
      ),
    });

    expect(result).toMatchObject({ kind: 'failed', reason: 'invalid_payload' });
    expect(await curatedState()).toEqual(before);
    expect(logger.error).toHaveBeenCalledWith('catalog.sync_failed', {
      reason: 'invalid_payload',
    });
  });

  it('lança na rodada agendada quando nenhum curado veio válido', async () => {
    await models.doc('gpt-4o-mini').set(curated());

    await expect(
      runModelSync(db, {
        fetch: openrouter(item('openai/gpt-4o-mini', { context_length: null })),
      }),
    ).rejects.toThrow('sincronizarModelos falhou: invalid_payload.');
  });

  it.each(['', '   '])(
    'ignora documento com openrouterId vazio (%j), sem ocultá-lo',
    async (openrouterId) => {
      await models.doc('gpt-4o-mini').set(curated());
      await models.doc('rascunho').set({ name: 'Rascunho', openrouterId });

      const result = await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

      expect(result).toMatchObject({ kind: 'synced', hidden: 0 });
      expect((await snapshot('rascunho')).data()).toEqual({ name: 'Rascunho', openrouterId });
    },
  );

  it('registra o conflito de escrita (FAILED_PRECONDITION) como write_conflict', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    vi.spyOn(WriteBatch.prototype, 'commit').mockRejectedValue(
      Object.assign(new Error('precondição'), { code: 9 }),
    );

    const result = await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect(result).toEqual({ kind: 'failed', reason: 'write_conflict' });
    expect(logger.error).toHaveBeenCalledWith('catalog.sync_failed', { reason: 'write_conflict' });
  });

  it('distingue outro erro de escrita (write_failed, com o código) do conflito', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    vi.spyOn(WriteBatch.prototype, 'commit').mockRejectedValue(
      Object.assign(new Error('indisponível'), { code: 14 }),
    );

    const result = await syncModels(db, { fetch: openrouter(item('openai/gpt-4o-mini')) });

    expect(result).toEqual({ kind: 'failed', reason: 'write_failed', code: 14 });
    expect(logger.error).toHaveBeenCalledWith('catalog.sync_failed', {
      reason: 'write_failed',
      code: 14,
    });
  });
});

describe('syncModels: alerta de variação de preço (#134)', () => {
  const PRICE_ALERT = 'catalog.sync_price_alert';
  const config = db.doc('config/catalog');

  /** Preços atuais do `curated()`: entrada US$ 0,10 e saída US$ 0,40 por milhão de tokens. */
  function priced(prompt: string, completion = '0.0000004', extra: Record<string, unknown> = {}) {
    return item('openai/gpt-4o-mini', { pricing: { prompt, completion, ...extra } });
  }

  function priceAlerts(): unknown[] {
    return vi
      .mocked(logger.warn)
      .mock.calls.filter(([event]) => event === PRICE_ALERT)
      .map(([, fields]) => fields as unknown);
  }

  beforeEach(async () => {
    await config.delete();
  });

  afterAll(async () => {
    await config.delete();
  });

  it('alta acima de 20%: registra modelo, preço antigo e novo, e o preço entra sozinho', async () => {
    await models.doc('gpt-4o-mini').set(curated());

    const result = await syncModels(db, { fetch: openrouter(priced('0.00000015')) });

    expect(result).toMatchObject({ kind: 'synced', updated: 1 });
    expect(priceAlerts()).toEqual([
      {
        modelId: 'gpt-4o-mini',
        openrouterId: 'openai/gpt-4o-mini',
        thresholdPercent: 20,
        prices: [
          {
            field: 'promptNanoUsdPerMTokens',
            previousNanoUsd: 100_000_000,
            nextNanoUsd: 150_000_000,
            changePercent: 50,
          },
        ],
      },
    ]);
    expect((await snapshot('gpt-4o-mini')).get('promptNanoUsdPerMTokens')).toBe(150_000_000);
  });

  it('queda acima de 20%: registra com a variação negativa', async () => {
    await models.doc('gpt-4o-mini').set(curated());

    await syncModels(db, { fetch: openrouter(priced('0.00000007')) });

    expect(priceAlerts()).toMatchObject([
      {
        modelId: 'gpt-4o-mini',
        prices: [{ previousNanoUsd: 100_000_000, nextNanoUsd: 70_000_000, changePercent: -30 }],
      },
    ]);
  });

  it.each([
    ['alta abaixo do percentual', '0.000000119'],
    ['alta de exatamente 20%', '0.00000012'],
    ['queda de exatamente 20%', '0.00000008'],
    ['preço igual', '0.0000001'],
  ])('não alerta: %s', async (_caso, prompt) => {
    await models.doc('gpt-4o-mini').set(curated());

    expect(await syncModels(db, { fetch: openrouter(priced(prompt)) })).toMatchObject({
      kind: 'synced',
    });

    expect(priceAlerts()).toEqual([]);
  });

  it.each([
    ['sem preço antigo no documento', {}, { image: '0.000217' }],
    ['preço que some da OpenRouter', { imageNanoUsdPerImage: 217_000 }, {}],
  ])('preço ausente não é zero, não alerta: %s', async (_caso, stored, pricing) => {
    await models.doc('gpt-4o-mini').set(curated(stored));

    await syncModels(db, { fetch: openrouter(priced('0.0000001', '0.0000004', pricing)) });

    expect(priceAlerts()).toEqual([]);
  });

  it('modelo que deixa de ser gratuito (preço 0) alerta, sem percentual', async () => {
    await models.doc('gpt-4o-mini').set(curated({ promptNanoUsdPerMTokens: 0 }));

    await syncModels(db, { fetch: openrouter(priced('0.0000001')) });

    expect(priceAlerts()).toMatchObject([
      { prices: [{ previousNanoUsd: 0, nextNanoUsd: 100_000_000, changePercent: null }] },
    ]);
  });

  it.each([-100_000_000, NaN, 100_000_000.5])(
    'preço anterior inválido (%s): log próprio, sem alerta, e o preço é corrigido',
    async (previous) => {
      await models.doc('gpt-4o-mini').set(curated({ promptNanoUsdPerMTokens: previous }));

      await syncModels(db, { fetch: openrouter(priced('0.00000015')) });

      expect(priceAlerts()).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith('catalog.sync_invalid_price', {
        modelId: 'gpt-4o-mini',
        openrouterId: 'openai/gpt-4o-mini',
        prices: [{ field: 'promptNanoUsdPerMTokens', side: 'previous' }],
      });
      expect((await snapshot('gpt-4o-mini')).get('promptNanoUsdPerMTokens')).toBe(150_000_000);
    },
  );

  describe('preço de imagem com zero explícito', () => {
    it.each([
      ['image', '0.000217', 'imageNanoUsdPerImage', 217_000],
      ['image_output', '0.00003', 'imageOutputNanoUsdPerMTokens', 30_000_000_000],
    ])('%s: alerta de positivo para 0 e de 0 para positivo', async (key, usd, field, nanoUsd) => {
      await models.doc('gpt-4o-mini').set(curated({ [field]: nanoUsd }));
      const run = (price: string) =>
        syncModels(db, {
          fetch: openrouter(priced('0.0000001', '0.0000004', { [key]: price })),
        });

      await run('0');

      expect(priceAlerts()).toMatchObject([
        { prices: [{ field, previousNanoUsd: nanoUsd, nextNanoUsd: 0, changePercent: -100 }] },
      ]);
      // O campo de preço continua saindo do documento: 0 não vira preço gravado.
      expect((await snapshot('gpt-4o-mini')).data()).not.toHaveProperty(field);

      // Zero que se repete não alerta nem regrava.
      expect(await run('0')).toMatchObject({ unchanged: 1 });
      expect(priceAlerts()).toHaveLength(1);

      await run(usd);

      expect(priceAlerts()).toHaveLength(2);
      expect(priceAlerts()[1]).toMatchObject({
        prices: [{ field, previousNanoUsd: 0, nextNanoUsd: nanoUsd, changePercent: null }],
      });
      expect((await snapshot('gpt-4o-mini')).data()).toMatchObject({ [field]: nanoUsd });
      expect((await snapshot('gpt-4o-mini')).data()).not.toHaveProperty('zeroPriceFields');
    });

    it('zero que vira ausente e depois volta positivo é sem dado: não alerta', async () => {
      await models.doc('gpt-4o-mini').set(curated());
      const extras = [{ image: '0' }, {}, { image: '0.000217' }];
      for (const extra of extras) {
        await syncModels(db, {
          fetch: openrouter(priced('0.0000001', '0.0000004', extra)),
        });
      }

      expect(priceAlerts()).toEqual([]);
    });
  });

  it('um log por modelo, com todos os preços que passaram do percentual', async () => {
    await models.doc('a').set(curated({ imageNanoUsdPerImage: 100_000 }));
    await models.doc('b').set(curated({ openrouterId: 'x/b' }));
    await models.doc('c').set(curated({ openrouterId: 'x/c' }));

    await syncModels(db, {
      fetch: openrouter(
        priced('0.0000002', '0.0000008', { image: '0.0002' }),
        item('x/b', { pricing: { prompt: '0.0000001', completion: '0.0000006' } }),
        item('x/c', { pricing: { prompt: '0.0000001', completion: '0.0000004' } }),
      ),
    });

    expect(priceAlerts()).toMatchObject([
      {
        modelId: 'a',
        prices: [
          { field: 'promptNanoUsdPerMTokens' },
          { field: 'completionNanoUsdPerMTokens' },
          { field: 'imageNanoUsdPerImage' },
        ],
      },
      { modelId: 'b', prices: [{ field: 'completionNanoUsdPerMTokens' }] },
    ]);
  });

  it('usa o percentual de config/catalog.priceAlertPercent', async () => {
    await config.set({ priceAlertPercent: 60 });
    await models.doc('gpt-4o-mini').set(curated());

    await syncModels(db, { fetch: openrouter(priced('0.00000015')) });
    expect(priceAlerts()).toEqual([]);

    await config.set({ priceAlertPercent: 5 });
    await syncModels(db, { fetch: openrouter(priced('0.00000016')) });
    expect(priceAlerts()).toMatchObject([{ thresholdPercent: 5 }]);
  });

  it.each([0, -5, '30', null])(
    'percentual inválido (%j): avisa e usa o padrão de 20',
    async (priceAlertPercent) => {
      await config.set({ priceAlertPercent });
      await models.doc('gpt-4o-mini').set(curated());

      await syncModels(db, { fetch: openrouter(priced('0.00000015')) });

      expect(logger.warn).toHaveBeenCalledWith('catalog.config_default', { reason: 'invalid' });
      expect(priceAlerts()).toMatchObject([{ thresholdPercent: 20 }]);
    },
  );

  it('não alerta quando a gravação falha: o preço novo não entrou', async () => {
    await models.doc('gpt-4o-mini').set(curated());
    vi.spyOn(WriteBatch.prototype, 'commit').mockRejectedValue(
      Object.assign(new Error('indisponível'), { code: 14 }),
    );

    expect(await syncModels(db, { fetch: openrouter(priced('0.00000015')) })).toMatchObject({
      kind: 'failed',
    });

    expect(priceAlerts()).toEqual([]);
  });
});
