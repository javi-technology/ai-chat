import {
  catalogResponseSchema,
  FREE_IMAGES_PER_DAY,
  generatedImageFileName,
  generateImageRequestSchema,
  IMAGE_GENERATION_MAX_OUTPUT_TOKENS,
  MAX_GENERATED_IMAGE_BYTES,
  MAX_IMAGE_PROMPT_CHARS,
  streamEventSchema,
} from './index';

const REQUEST_ID = '0b6f8a52-3c1d-4e0f-9a7b-2d5c6e7f8a9b';

describe('generateImageRequestSchema (#126)', () => {
  it('aceita requestId UUID e a descrição, tirando espaços das pontas', () => {
    expect(
      generateImageRequestSchema.parse({ requestId: REQUEST_ID, prompt: '  um gato  ' }),
    ).toEqual({ requestId: REQUEST_ID, prompt: 'um gato' });
  });

  it('aceita dizer se a tela anunciou a imagem como grátis (#132)', () => {
    const request = { requestId: REQUEST_ID, prompt: 'um gato', announcedFree: true };
    expect(generateImageRequestSchema.parse(request)).toEqual(request);
    expect(generateImageRequestSchema.safeParse({ ...request, announcedFree: 1 }).success).toBe(
      false,
    );
  });

  it('recusa descrição vazia, longa demais, requestId inválido e campo a mais', () => {
    const base = { requestId: REQUEST_ID, prompt: 'um gato' };
    expect(generateImageRequestSchema.safeParse({ ...base, prompt: '   ' }).success).toBe(false);
    expect(
      generateImageRequestSchema.safeParse({
        ...base,
        prompt: 'a'.repeat(MAX_IMAGE_PROMPT_CHARS + 1),
      }).success,
    ).toBe(false);
    expect(
      generateImageRequestSchema.safeParse({ ...base, prompt: 'a'.repeat(MAX_IMAGE_PROMPT_CHARS) })
        .success,
    ).toBe(true);
    expect(generateImageRequestSchema.safeParse({ ...base, requestId: 'x' }).success).toBe(false);
    // Geração usa só a descrição (Ateliê): imagem anexada não entra.
    expect(
      generateImageRequestSchema.safeParse({ ...base, images: [{ dataUrl: 'data:image/png' }] })
        .success,
    ).toBe(false);
  });
});

describe('cartão e nova tentativa na geração (#152)', () => {
  it('aceita intentId ou retryOf, nunca os dois juntos', () => {
    const base = { requestId: REQUEST_ID, prompt: 'um gato' };
    expect(generateImageRequestSchema.safeParse({ ...base, intentId: 'i1' }).success).toBe(true);
    expect(generateImageRequestSchema.safeParse({ ...base, retryOf: 'm1' }).success).toBe(true);
    expect(
      generateImageRequestSchema.safeParse({ ...base, intentId: 'i1', retryOf: 'm1' }).success,
    ).toBe(false);
  });
});

describe('limites da geração de imagem (#126)', () => {
  it('reserva 2048 tokens de saída e aceita imagem de até 4 MB', () => {
    expect(IMAGE_GENERATION_MAX_OUTPUT_TOKENS).toBe(2048);
    expect(MAX_GENERATED_IMAGE_BYTES).toBe(4 * 1024 * 1024);
  });
});

describe('catalogResponseSchema.imageGeneration (#126)', () => {
  const catalog = {
    planId: 'free',
    freeModels: null,
    models: [],
    balance: { availableMicropoints: 0, nextExpiration: null },
  };

  it('traz o custo indicativo e o pior caso da imagem, ou null sem geração', () => {
    const imageGeneration = {
      indicativeMicropoints: 111_000_000,
      worstCaseMicropoints: 178_000_000,
      dailyFree: { remaining: 5, limit: 5 },
    };
    expect(catalogResponseSchema.parse({ ...catalog, imageGeneration }).imageGeneration).toEqual(
      imageGeneration,
    );
    expect(
      catalogResponseSchema.parse({ ...catalog, imageGeneration: null }).imageGeneration,
    ).toBeNull();
  });

  it('recusa valor negativo ou fracionário', () => {
    const base = { dailyFree: null };
    for (const imageGeneration of [
      { ...base, indicativeMicropoints: -1, worstCaseMicropoints: 1 },
      { ...base, indicativeMicropoints: 1, worstCaseMicropoints: 1.5 },
      { indicativeMicropoints: 1, worstCaseMicropoints: 1 },
      { ...base, indicativeMicropoints: 1, worstCaseMicropoints: 1, dailyFree: 'outro' },
    ]) {
      expect(catalogResponseSchema.safeParse({ ...catalog, imageGeneration }).success).toBe(false);
    }
  });
});

describe('generatedImageFileName (#126)', () => {
  it('usa a data e a hora de São Paulo e a extensão do formato', () => {
    // 2026-12-20 02:05 UTC = 2026-12-19 23:05 em São Paulo.
    const at = new Date('2026-12-20T02:05:00Z');
    expect(generatedImageFileName(at, 'image/png')).toBe('javi-chat-imagem-20261219-2305.png');
    expect(generatedImageFileName(at, 'image/jpeg')).toBe('javi-chat-imagem-20261219-2305.jpg');
    expect(generatedImageFileName(at, 'image/webp')).toBe('javi-chat-imagem-20261219-2305.webp');
  });
});

describe('imagens grátis do dia no Free (#151)', () => {
  const catalog = {
    planId: 'free',
    freeModels: null,
    models: [],
    balance: { availableMicropoints: 0, nextExpiration: null },
  };
  const cost = { indicativeMicropoints: 1, worstCaseMicropoints: 2 };

  it('o Free tem 5 imagens grátis por dia', () => {
    expect(FREE_IMAGES_PER_DAY).toBe(5);
  });

  it('Free: quantas grátis restam hoje, de 5 a 0 (esgotadas), sem limite por conversa', () => {
    for (const remaining of [5, 3, 1, 0]) {
      const imageGeneration = { ...cost, dailyFree: { remaining, limit: 5 } };
      expect(catalogResponseSchema.parse({ ...catalog, imageGeneration }).imageGeneration).toEqual(
        imageGeneration,
      );
    }
  });

  it('recusa restante negativo, fracionário ou acima do limite', () => {
    for (const dailyFree of [
      { remaining: -1, limit: 5 },
      { remaining: 1.5, limit: 5 },
      { remaining: 6, limit: 5 },
      { remaining: 0, limit: 0 },
      'available',
    ]) {
      const imageGeneration = { ...cost, dailyFree };
      expect(catalogResponseSchema.safeParse({ ...catalog, imageGeneration }).success).toBe(false);
    }
  });

  it('Plus e Pro: sem imagem grátis (null), sem contagem', () => {
    const imageGeneration = { ...cost, dailyFree: null };
    expect(
      catalogResponseSchema.parse({ ...catalog, planId: 'plus', imageGeneration }).imageGeneration,
    ).toEqual(imageGeneration);
  });
});

describe('streamEventSchema.done com a imagem gerada (#126)', () => {
  it('leva o anexo e se veio da imagem grátis do dia; texto segue sem o campo', () => {
    const done = {
      type: 'done',
      emptyResponse: false,
      image: { attachmentId: 'img1', dailyFree: true },
    };
    expect(streamEventSchema.parse(done)).toEqual(done);
    expect(streamEventSchema.parse({ type: 'done', emptyResponse: false })).not.toHaveProperty(
      'image',
    );
    expect(
      streamEventSchema.safeParse({ ...done, image: { attachmentId: '', dailyFree: true } })
        .success,
    ).toBe(false);
  });
});
