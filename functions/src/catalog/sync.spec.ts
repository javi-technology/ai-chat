import { Timestamp, WriteBatch, type DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { MODELS_TIMEOUT_MS } from '../openrouter/models';
import { testDb } from '../testing/firestore';
import { acceptsImages, generatesImages, readModel } from './catalog';
import { runModelSync, syncModels } from './sync';

const db = testDb();
const models = db.collection('models');

/** Documento curado como a operação o cria (preço antigo ≈ 7% abaixo do `item()`: entra sozinho). */
function curated(overrides: Record<string, unknown> = {}) {
  return {
    openrouterId: 'openai/gpt-4o-mini',
    name: 'GPT-4o mini',
    tier: 'basic',
    contextTokens: 64_000,
    promptNanoUsdPerMTokens: 140_000_000,
    completionNanoUsdPerMTokens: 560_000_000,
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
        promptNanoUsdPerMTokens: 140_000_000,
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

describe('syncModels: alta de preço retida para revisão (#134)', () => {
  const PENDING = 'pendingPriceIncreases';
  const config = db.doc('config/catalog');
  const day1 = new Date('2027-01-10T06:00:00Z');
  const day2 = new Date('2027-01-11T06:00:00Z');

  /** Em vigor: entrada US$ 0,10 e saída US$ 0,40 por milhão de tokens. */
  function stored(overrides: Record<string, unknown> = {}) {
    return curated({
      promptNanoUsdPerMTokens: 100_000_000,
      completionNanoUsdPerMTokens: 400_000_000,
      ...overrides,
    });
  }

  /** Item da OpenRouter com os preços dados (USD por token). */
  function priced(prompt: string, completion = '0.0000004', extra: Record<string, unknown> = {}) {
    return item('openai/gpt-4o-mini', { pricing: { prompt, completion, ...extra } });
  }

  function sync(now: Date, ...data: unknown[]) {
    return syncModels(db, { fetch: openrouter(...data), now: () => now });
  }

  async function model() {
    return (await snapshot('gpt-4o-mini')).data() ?? {};
  }

  function pendingPrompt(nextNanoUsd: number, changePercent: number, detectedAt: Date) {
    return {
      promptNanoUsdPerMTokens: {
        previousNanoUsd: 100_000_000,
        nextNanoUsd,
        changePercent,
        detectedAt: Timestamp.fromDate(detectedAt),
      },
    };
  }

  function priceAlerts(): unknown[] {
    return vi
      .mocked(logger.warn)
      .mock.calls.filter(([event]) => event === 'catalog.sync_price_alert')
      .map(([, fields]) => fields as unknown);
  }

  beforeEach(async () => {
    await config.delete();
    await models.doc('gpt-4o-mini').set(stored());
  });

  afterAll(async () => {
    await config.delete();
  });

  it.each([
    ['abaixo do percentual', '0.000000119', 119_000_000],
    ['de exatamente 20%', '0.00000012', 120_000_000],
  ])('alta %s entra sozinha, sem alerta nem pendência', async (_caso, prompt, expected) => {
    expect(await sync(day1, priced(prompt))).toMatchObject({ updated: 1, pendingReview: 0 });

    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: expected });
    expect(await model()).not.toHaveProperty(PENDING);
    expect(priceAlerts()).toEqual([]);
  });

  it('alta acima de 20% fica retida: vale o preço anterior, com pendência e alerta', async () => {
    const result = await sync(day1, priced('0.00000015', '0.00000044'));

    expect(result).toMatchObject({ kind: 'synced', pendingReview: 1 });
    expect(await model()).toMatchObject({
      promptNanoUsdPerMTokens: 100_000_000,
      // Os outros campos do mesmo modelo seguem sincronizados.
      completionNanoUsdPerMTokens: 440_000_000,
      contextTokens: 128_000,
    });
    expect((await model())[PENDING]).toEqual(pendingPrompt(150_000_000, 50, day1));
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
            held: true,
          },
        ],
      },
    ]);
    // O documento com pendência continua válido para o chat, no preço anterior.
    expect((await readModel(db, 'gpt-4o-mini')).promptNanoUsdPerMTokens).toBe(100_000_000);
  });

  it('pendente que se repete não é aplicado, regravado nem alertado de novo', async () => {
    await sync(day1, priced('0.00000015'));
    const before = await snapshot('gpt-4o-mini');

    const result = await sync(day2, priced('0.00000015'));

    expect(result).toMatchObject({ updated: 0, unchanged: 1, pendingReview: 1 });
    const after = await snapshot('gpt-4o-mini');
    expect(after.updateTime).toEqual(before.updateTime);
    expect(after.get('promptNanoUsdPerMTokens')).toBe(100_000_000);
    expect(priceAlerts()).toHaveLength(1);
  });

  it('pendente que muda de valor é substituído, com data e alerta novos', async () => {
    await sync(day1, priced('0.00000015'));

    await sync(day2, priced('0.00000018'));

    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 100_000_000 });
    expect((await model())[PENDING]).toEqual(pendingPrompt(180_000_000, 80, day2));
    expect(priceAlerts()).toHaveLength(2);
  });

  describe('aprovação', () => {
    beforeEach(async () => {
      await sync(day1, priced('0.00000015'));
      await models
        .doc('gpt-4o-mini')
        .update({ [`${PENDING}.promptNanoUsdPerMTokens.approved`]: true });
      vi.mocked(logger.warn).mockClear();
    });

    it('o aprovado entra na sincronização seguinte e a pendência sai', async () => {
      expect(await sync(day2, priced('0.00000015'))).toMatchObject({
        updated: 1,
        pendingReview: 0,
      });

      expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 150_000_000 });
      expect(await model()).not.toHaveProperty(PENDING);
      expect(priceAlerts()).toEqual([]);
      expect(logger.info).toHaveBeenCalledWith('catalog.sync_price_approved', {
        modelId: 'gpt-4o-mini',
        fields: ['promptNanoUsdPerMTokens'],
      });
    });

    it('vale para preço menor que o aprovado', async () => {
      await sync(day2, priced('0.00000013'));

      expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 130_000_000 });
      expect(await model()).not.toHaveProperty(PENDING);
    });

    it('não vale para preço maior que o aprovado: volta a ficar pendente', async () => {
      await sync(day2, priced('0.00000018'));

      expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 100_000_000 });
      expect((await model())[PENDING]).toEqual(pendingPrompt(180_000_000, 80, day2));
      expect(priceAlerts()).toHaveLength(1);
    });
  });

  it.each(['true', 1, false])('approved: %j não aprova', async (approved) => {
    await sync(day1, priced('0.00000015'));
    await models
      .doc('gpt-4o-mini')
      .update({ [`${PENDING}.promptNanoUsdPerMTokens.approved`]: approved });

    await sync(day2, priced('0.00000015'));

    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 100_000_000 });
    expect(await model()).toHaveProperty(PENDING);
  });

  it('queda acima de 20% entra normalmente, com alerta', async () => {
    await sync(day1, priced('0.00000007'));

    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 70_000_000 });
    expect(await model()).not.toHaveProperty(PENDING);
    expect(priceAlerts()).toMatchObject([{ prices: [{ changePercent: -30, held: false }] }]);
  });

  it.each([
    ['queda', '0.00000009', 90_000_000],
    ['volta ao preço em vigor', '0.0000001', 100_000_000],
    ['alta que caiu para dentro do percentual', '0.00000011', 110_000_000],
  ])('%s descarta a pendência', async (_caso, prompt, expected) => {
    await sync(day1, priced('0.00000015'));

    await sync(day2, priced(prompt));

    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: expected });
    expect(await model()).not.toHaveProperty(PENDING);
  });

  describe('preço ausente não é zero', () => {
    it('sem preço anterior, o novo entra sem pendência nem alerta', async () => {
      await sync(day1, priced('0.0000001', '0.0000004', { image: '0.000217' }));

      expect(await model()).toMatchObject({ imageNanoUsdPerImage: 217_000 });
      expect(await model()).not.toHaveProperty(PENDING);
      expect(priceAlerts()).toEqual([]);
    });

    it('preço que some da OpenRouter sai com a pendência, sem alerta novo', async () => {
      await models.doc('gpt-4o-mini').update({ imageNanoUsdPerImage: 100_000 });
      await sync(day1, priced('0.0000001', '0.0000004', { image: '0.0002' }));
      expect(await model()).toHaveProperty([PENDING, 'imageNanoUsdPerImage']);

      await sync(day2, priced('0.0000001'));

      expect(await model()).not.toHaveProperty('imageNanoUsdPerImage');
      expect(await model()).not.toHaveProperty(PENDING);
      expect(priceAlerts()).toHaveLength(1);
    });

    it('item inválido da OpenRouter não mexe na pendência', async () => {
      await models.doc('b').set(stored({ openrouterId: 'x/b' }));
      await sync(day1, priced('0.00000015'), item('x/b'));
      const before = await snapshot('gpt-4o-mini');

      await sync(day2, priced('-1', '-1'), item('x/b'));

      expect((await snapshot('gpt-4o-mini')).updateTime).toEqual(before.updateTime);
    });
  });

  it('modelo que deixa de ser gratuito (preço 0) fica retido, sem percentual', async () => {
    await models.doc('gpt-4o-mini').set(stored({ promptNanoUsdPerMTokens: 0 }));

    await sync(day1, priced('0.0000001'));

    expect(await model()).toMatchObject({
      promptNanoUsdPerMTokens: 0,
      [PENDING]: { promptNanoUsdPerMTokens: { previousNanoUsd: 0, changePercent: null } },
    });
  });

  it('um alerta por modelo, com todos os preços que passaram do percentual', async () => {
    await models.doc('gpt-4o-mini').update({ imageNanoUsdPerImage: 100_000 });
    await models.doc('b').set(stored({ openrouterId: 'x/b' }));
    await models.doc('c').set(stored({ openrouterId: 'x/c' }));

    const result = await sync(
      day1,
      priced('0.0000002', '0.0000008', { image: '0.0002' }),
      item('x/b', { pricing: { prompt: '0.0000001', completion: '0.0000006' } }),
      item('x/c', { pricing: { prompt: '0.0000001', completion: '0.0000004' } }),
    );

    expect(result).toMatchObject({ pendingReview: 2 });
    expect(priceAlerts()).toHaveLength(2);
    expect(priceAlerts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          modelId: 'gpt-4o-mini',
          prices: [
            expect.objectContaining({ field: 'promptNanoUsdPerMTokens' }),
            expect.objectContaining({ field: 'completionNanoUsdPerMTokens' }),
            expect.objectContaining({ field: 'imageNanoUsdPerImage' }),
          ],
        }),
        expect.objectContaining({
          modelId: 'b',
          prices: [expect.objectContaining({ field: 'completionNanoUsdPerMTokens' })],
        }),
      ]),
    );
  });

  it('usa o percentual de config/catalog.priceAlertPercent', async () => {
    await config.set({ priceAlertPercent: 60 });
    await sync(day1, priced('0.00000015'));
    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 150_000_000 });
    expect(priceAlerts()).toEqual([]);

    await config.set({ priceAlertPercent: 5 });
    await sync(day2, priced('0.00000016'));
    expect(await model()).toMatchObject({ promptNanoUsdPerMTokens: 150_000_000 });
    expect(priceAlerts()).toMatchObject([{ thresholdPercent: 5 }]);
  });

  it.each([0, -5, '30', null])(
    'percentual inválido (%j): avisa e usa o padrão de 20',
    async (priceAlertPercent) => {
      await config.set({ priceAlertPercent });

      await sync(day1, priced('0.00000015'));

      expect(logger.warn).toHaveBeenCalledWith('catalog.config_default', { reason: 'invalid' });
      expect(priceAlerts()).toMatchObject([{ thresholdPercent: 20 }]);
    },
  );

  it('não alerta quando a gravação falha', async () => {
    vi.spyOn(WriteBatch.prototype, 'commit').mockRejectedValue(
      Object.assign(new Error('indisponível'), { code: 14 }),
    );

    expect(await sync(day1, priced('0.00000015'))).toMatchObject({ kind: 'failed' });

    expect(priceAlerts()).toEqual([]);
  });
});
