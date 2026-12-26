import type { CatalogEntry } from '../catalog/catalog';
import { testModel } from '../testing/chat';
import { fallbackCandidates } from './fallback-models';

function entry(id: string, overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return { ...testModel({ openrouterId: `vendor/${id}` }), id, ...overrides } as CatalogEntry;
}

/** Preço de entrada e saída iguais, para ordenar por custo. */
function price(nanoUsd: number) {
  return { promptNanoUsdPerMTokens: nanoUsd, completionNanoUsdPerMTokens: nanoUsd };
}

function candidates(
  model: CatalogEntry,
  others: readonly CatalogEntry[],
  options: Partial<Parameters<typeof fallbackCandidates>[0]> = {},
): string[] {
  return fallbackCandidates({
    model,
    models: [model, ...others],
    allowedIds: [model, ...others].map((item) => item.id),
    inputTokens: 100,
    contextTokens: 150,
    maxTokens: 50,
    images: 0,
    ...options,
  }).map((item) => item.id);
}

describe('fallbackCandidates (#131)', () => {
  it('na mesma faixa, do mais barato ao mais caro, mesmo custando mais que o pedido', () => {
    const model = entry('titular', { tier: 'advanced', ...price(5_000_000) });
    const others = [
      entry('caro', { tier: 'advanced', ...price(6_000_000) }),
      entry('barato', { tier: 'advanced', ...price(4_000_000) }),
    ];

    expect(candidates(model, others)).toEqual(['barato', 'caro']);
  });

  it.each(['basic', 'advanced', 'premium'] as const)(
    'modelo da faixa %s não substitui um da standard',
    (tier) => {
      const model = entry('titular', { tier: 'standard' });

      expect(candidates(model, [entry('outra-faixa', { tier })])).toEqual([]);
    },
  );

  it('empate de custo: ordem estável pelo id', () => {
    const model = entry('titular');

    expect(candidates(model, [entry('b'), entry('a')])).toEqual(['a', 'b']);
  });

  it('só modelos que o usuário acessa', () => {
    const model = entry('titular');

    expect(
      candidates(model, [entry('meu'), entry('de-outro-plano')], {
        allowedIds: ['titular', 'meu'],
      }),
    ).toEqual(['meu']);
  });

  it('sem o próprio modelo nem o mesmo slug da OpenRouter repetido', () => {
    const model = entry('titular');
    const others = [
      entry('copia', { openrouterId: model.openrouterId }),
      entry('a', { openrouterId: 'vendor/igual' }),
      entry('b', { openrouterId: 'vendor/igual' }),
    ];

    expect(candidates(model, others)).toEqual(['a']);
  });

  it('só com contexto para a conversa, a política e a imagem', () => {
    const model = entry('titular');
    const others = [entry('curto', { contextTokens: 149 }), entry('exato', { contextTokens: 150 })];

    expect(candidates(model, others)).toEqual(['exato']);
  });

  it('com imagem na mensagem, só modelos com visão', () => {
    const model = entry('titular', { inputModalities: ['text', 'image'] });
    const others = [
      entry('sem-dado'),
      entry('so-texto', { inputModalities: ['text'] }),
      entry('visao', { inputModalities: ['text', 'image'] }),
    ];

    expect(candidates(model, others, { images: 1 })).toEqual(['visao']);
    expect(candidates(model, others)).toEqual(['sem-dado', 'so-texto', 'visao']);
  });

  it('o preço por imagem entra na ordem', () => {
    const vision = { inputModalities: ['text', 'image'] };
    const model = entry('titular', vision);
    const others = [
      entry('cobra-imagem', { ...vision, imageNanoUsdPerImage: 1_000 }),
      entry('sem-custo-de-imagem', { ...vision, ...price(3_000_000) }),
    ];

    expect(candidates(model, others, { images: 1 })).toEqual([
      'sem-custo-de-imagem',
      'cobra-imagem',
    ]);
  });
});
