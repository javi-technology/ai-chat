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

function openrouter(...data: unknown[]) {
  return vi.fn<typeof fetch>().mockResolvedValue(
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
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
