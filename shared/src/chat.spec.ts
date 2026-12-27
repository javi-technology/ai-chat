import {
  ACCEPTED_IMAGE_TYPES,
  BRAND_LABELS,
  catalogResponseSchema,
  conversationTitleSchema,
  estimateContextTokens,
  estimateImageTokens,
  estimateTokens,
  IMAGE_TOKENS_ESTIMATE,
  isLongConversation,
  LONG_CONVERSATION_RATIO,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_FILE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  MAX_MESSAGE_CHARS,
  sendMessageRequestSchema,
  streamEventSchema,
  titleFromFirstMessage,
  withImageMarkers,
} from './chat';
import { BRANDS } from './catalog-keys';

const REQUEST_ID = '0b6f8a52-3c1d-4e0f-9a7b-2d5c6e7f8a9b';

describe('sendMessageRequestSchema', () => {
  it('aceita requestId UUID, modelo e conteúdo, tirando espaços das pontas', () => {
    expect(
      sendMessageRequestSchema.parse({ requestId: REQUEST_ID, modelId: 'm1', content: '  oi  ' }),
    ).toEqual({ requestId: REQUEST_ID, modelId: 'm1', content: 'oi' });
  });

  it('rejeita conteúdo vazio, requestId que não é UUID e modelo ausente', () => {
    const base = { requestId: REQUEST_ID, modelId: 'm1', content: 'oi' };
    expect(sendMessageRequestSchema.safeParse({ ...base, content: '   ' }).success).toBe(false);
    expect(sendMessageRequestSchema.safeParse({ ...base, requestId: 'abc' }).success).toBe(false);
    expect(sendMessageRequestSchema.safeParse({ ...base, modelId: '' }).success).toBe(false);
  });

  it('aceita a chave de idempotência do envio, separada do requestId (#123)', () => {
    const idempotencyKey = '7d3c1b2a-9e8f-4a6b-8c5d-1e2f3a4b5c6d';
    const base = { requestId: REQUEST_ID, modelId: 'm1', content: 'oi' };
    expect(sendMessageRequestSchema.parse({ ...base, idempotencyKey })).toEqual({
      ...base,
      idempotencyKey,
    });
    // Sem a chave (aba aberta antes do deploy), o envio segue como antes.
    expect(sendMessageRequestSchema.parse(base)).toEqual(base);
  });

  it('rejeita chave de idempotência que não é UUID (#123)', () => {
    const base = { requestId: REQUEST_ID, modelId: 'm1', content: 'oi' };
    expect(sendMessageRequestSchema.safeParse({ ...base, idempotencyKey: 'abc' }).success).toBe(
      false,
    );
  });

  const image = { dataUrl: 'data:image/jpeg;base64,/9j/', width: 1568, height: 1176 };

  it('aceita uma imagem com texto ou sem texto (#83)', () => {
    const base = { requestId: REQUEST_ID, modelId: 'm1' };
    expect(sendMessageRequestSchema.parse({ ...base, content: 'oi', images: [image] })).toEqual({
      ...base,
      content: 'oi',
      images: [image],
    });
    expect(sendMessageRequestSchema.parse({ ...base, content: '  ', images: [image] })).toEqual({
      ...base,
      content: '',
      images: [image],
    });
  });

  it('rejeita mensagem sem texto e sem imagem, mais de uma imagem e medidas inválidas', () => {
    const base = { requestId: REQUEST_ID, modelId: 'm1', content: 'oi' };
    expect(sendMessageRequestSchema.safeParse({ ...base, content: '', images: [] }).success).toBe(
      false,
    );
    expect(sendMessageRequestSchema.safeParse({ ...base, images: [image, image] }).success).toBe(
      false,
    );
    expect(
      sendMessageRequestSchema.safeParse({ ...base, images: [{ ...image, width: 0 }] }).success,
    ).toBe(false);
    expect(
      sendMessageRequestSchema.safeParse({ ...base, images: [{ ...image, height: 1569 }] }).success,
    ).toBe(false);
    expect(
      sendMessageRequestSchema.safeParse({ ...base, images: [{ ...image, dataUrl: 'http://x' }] })
        .success,
    ).toBe(false);
  });

  it('cartão e nova tentativa (#152): intentId e retryOf se excluem e não vêm com images', () => {
    const base = { requestId: REQUEST_ID, modelId: 'm1', content: 'oi' };
    expect(sendMessageRequestSchema.safeParse({ ...base, intentId: 'i1' }).success).toBe(true);
    expect(sendMessageRequestSchema.safeParse({ ...base, retryOf: 'm1' }).success).toBe(true);
    expect(
      sendMessageRequestSchema.safeParse({ ...base, intentId: 'i1', retryOf: 'm1' }).success,
    ).toBe(false);
    // A imagem do cartão é a guardada nele; a descrição da falha não tem imagem.
    expect(
      sendMessageRequestSchema.safeParse({ ...base, intentId: 'i1', images: [image] }).success,
    ).toBe(false);
    expect(
      sendMessageRequestSchema.safeParse({ ...base, retryOf: 'm1', images: [image] }).success,
    ).toBe(false);
  });
});

describe('limites de imagem (#83, decisão do dono)', () => {
  it('1 imagem por mensagem, PNG/JPEG/WebP, 10 MB no arquivo, 1568 px e 700 KB comprimida', () => {
    expect(MAX_IMAGES_PER_MESSAGE).toBe(1);
    expect(ACCEPTED_IMAGE_TYPES).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(MAX_IMAGE_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_IMAGE_DIMENSION).toBe(1568);
    expect(MAX_IMAGE_BYTES).toBe(700 * 1024);
  });

  it('estima um teto fixo de tokens por imagem, para a reserva de pior caso', () => {
    expect(IMAGE_TOKENS_ESTIMATE).toBe(3000);
    expect(estimateImageTokens(0)).toBe(0);
    expect(estimateImageTokens(2)).toBe(6000);
  });
});

describe('withImageMarkers (#105)', () => {
  it('põe um marcador [imagem] por anexo, depois do texto', () => {
    expect(withImageMarkers('Veja', 0)).toBe('Veja');
    expect(withImageMarkers('Veja', 2)).toBe('Veja\n[imagem]\n[imagem]');
  });

  it('mensagem só com imagem vira só o marcador', () => {
    expect(withImageMarkers('', 1)).toBe('[imagem]');
    expect(withImageMarkers('', 0)).toBe('');
  });
});

describe('MAX_MESSAGE_CHARS', () => {
  it('é 100 mil caracteres', () => {
    expect(MAX_MESSAGE_CHARS).toBe(100_000);
  });
});

describe('conversationTitleSchema', () => {
  it('tira espaços e aceita até 100 caracteres', () => {
    expect(conversationTitleSchema.parse('  Receitas  ')).toBe('Receitas');
    expect(conversationTitleSchema.safeParse('a'.repeat(101)).success).toBe(false);
    expect(conversationTitleSchema.safeParse('  ').success).toBe(false);
  });
});

describe('titleFromFirstMessage', () => {
  it('usa o começo da primeira mensagem, numa linha, com reticências se cortar', () => {
    expect(titleFromFirstMessage('Como faço\num bolo?')).toBe('Como faço um bolo?');
    const long = 'palavra '.repeat(20);
    const title = titleFromFirstMessage(long);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith('…')).toBe(true);
  });

  it('mensagem só com imagem vira o título "Imagem" (#83)', () => {
    expect(titleFromFirstMessage('')).toBe('Imagem');
    expect(titleFromFirstMessage('  \n ')).toBe('Imagem');
  });
});

describe('estimateTokens', () => {
  it('estima para cima: um token a cada 3 caracteres', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(2);
  });

  it('soma um custo fixo por mensagem no contexto', () => {
    expect(estimateContextTokens(['abc', 'abcd'])).toBe(1 + 2 + 2 * 4);
  });
});

describe('isLongConversation', () => {
  it('avisa a partir da fração configurada do contexto efetivo', () => {
    expect(LONG_CONVERSATION_RATIO).toBe(0.5);
    expect(isLongConversation(499, 1000)).toBe(false);
    expect(isLongConversation(500, 1000)).toBe(true);
  });
});

describe('catalogResponseSchema', () => {
  const model = (brand: string, id = `m-${brand}`) => ({
    id,
    brand,
    indicativeMicropoints: 1_000_000,
    contextTokens: 8000,
    acceptsImages: true,
  });
  const balance = { availableMicropoints: 0, nextExpiration: null };

  it('aceita os modelos do plano por marca, com custo indicativo em micropontos (#92)', () => {
    const catalog = {
      planId: 'free',
      freeModels: null,
      imageGeneration: null,
      pause: null,
      models: [model('claude'), model('gpt'), model('gemini')],
      balance: {
        availableMicropoints: 5_000_000_000,
        nextExpiration: { micropoints: 1_000_000, expiresAt: '2027-03-03T15:00:00.000Z' },
      },
    };
    expect(catalogResponseSchema.parse(catalog)).toEqual(catalog);
  });

  it('exige o resumo do saldo (#91)', () => {
    const catalog = {
      planId: 'free',
      freeModels: null,
      imageGeneration: null,
      models: [model('gpt')],
    };
    expect(catalogResponseSchema.safeParse(catalog).success).toBe(false);
    expect(
      catalogResponseSchema.safeParse({
        ...catalog,
        balance: { availableMicropoints: 0, nextExpiration: null },
      }).success,
    ).toBe(true);
  });

  it('não leva o nome técnico do modelo, só o id e a marca (#92)', () => {
    const catalog = {
      planId: 'free',
      freeModels: null,
      models: [{ ...model('gpt'), name: 'GPT-4.1 Nano' }],
      balance,
      imageGeneration: null,
    };
    const [parsed] = catalogResponseSchema.parse(catalog).models;
    expect(parsed).not.toHaveProperty('name');
  });

  it('exige freeModels: null com o saldo do plano ou free_quota na cota do Free (#102)', () => {
    const catalog = { planId: 'plus', models: [model('gpt')], balance, imageGeneration: null };
    expect(catalogResponseSchema.safeParse(catalog).success).toBe(false);
    for (const freeModels of [null, 'free_quota'] as const) {
      expect(catalogResponseSchema.parse({ ...catalog, freeModels }).freeModels).toBe(freeModels);
    }
    // O rebaixamento com sobra paga acabou: não há mais esse motivo.
    for (const freeModels of ['paid_leftover', 'outro']) {
      expect(catalogResponseSchema.safeParse({ ...catalog, freeModels }).success).toBe(false);
    }
  });

  it('recusa marca fora de Claude, GPT e Gemini (#92)', () => {
    const catalog = { planId: 'free', freeModels: null, models: [model('llama')], balance };
    expect(catalogResponseSchema.safeParse(catalog).success).toBe(false);
  });

  it('aceita vários modelos na mesma marca, sem repetir o mesmo modelo nela (#102)', () => {
    const catalog = { planId: 'plus', freeModels: null, balance, imageGeneration: null };
    const models = [model('gpt', 'a'), model('gpt', 'b')];
    expect(catalogResponseSchema.parse({ ...catalog, models }).models).toEqual(models);
    expect(
      catalogResponseSchema.safeParse({ ...catalog, models: [...models, model('gpt', 'a')] })
        .success,
    ).toBe(false);
  });

  it('exige acceptsImages em cada modelo (#83)', () => {
    const withoutImages: Partial<ReturnType<typeof model>> = model('gpt');
    delete withoutImages.acceptsImages;
    const catalog = { planId: 'free', freeModels: null, models: [withoutImages], balance };
    expect(catalogResponseSchema.safeParse(catalog).success).toBe(false);
  });
});

describe('BRANDS (#92)', () => {
  it('ficam na ordem Claude, GPT e Gemini, com o nome público da marca', () => {
    expect(BRANDS).toEqual(['claude', 'gpt', 'gemini']);
    expect(BRANDS.map((brand) => BRAND_LABELS[brand])).toEqual(['Claude', 'GPT', 'Gemini']);
  });
});

describe('streamEventSchema', () => {
  it('reconhece os eventos do stream', () => {
    expect(streamEventSchema.parse({ type: 'delta', text: 'oi' })).toEqual({
      type: 'delta',
      text: 'oi',
    });
    expect(streamEventSchema.parse({ type: 'done', emptyResponse: false }).type).toBe('done');
    expect(
      streamEventSchema.parse({ type: 'error', code: 'MODEL_UNAVAILABLE', message: 'x' }).type,
    ).toBe('error');
    expect(
      streamEventSchema.parse({
        type: 'start',
        conversationId: 'c',
        userMessageId: 'a',
        assistantMessageId: 'b',
      }).type,
    ).toBe('start');
    // O start leva a conversa: num chat novo, ela só nasce com o envio aceito.
    expect(
      streamEventSchema.safeParse({ type: 'start', userMessageId: 'a', assistantMessageId: 'b' })
        .success,
    ).toBe(false);
    expect(streamEventSchema.safeParse({ type: 'outro' }).success).toBe(false);
  });

  it('o done diz, pela marca, quando outro modelo respondeu (#131)', () => {
    const done = { type: 'done', emptyResponse: false };
    const fallback = { requested: 'gpt', served: 'claude' };
    expect(streamEventSchema.parse({ ...done, fallback })).toEqual({ ...done, fallback });
    expect(streamEventSchema.safeParse({ ...done, fallback: { requested: 'gpt' } }).success).toBe(
      false,
    );
  });
});
