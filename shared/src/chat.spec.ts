import {
  catalogResponseSchema,
  conversationTitleSchema,
  estimateContextTokens,
  estimateTokens,
  isLongConversation,
  LONG_CONVERSATION_RATIO,
  MAX_MESSAGE_CHARS,
  sendMessageRequestSchema,
  streamEventSchema,
  titleFromFirstMessage,
} from './chat';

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
  it('aceita faixas com modelos e custo indicativo em micropontos', () => {
    const catalog = {
      planId: 'free',
      tiers: [
        {
          tier: 'basic',
          available: true,
          models: [
            {
              id: 'm1',
              name: 'Modelo 1',
              indicativeMicropoints: 1_000_000,
              contextTokens: 8000,
              acceptsImages: true,
            },
          ],
        },
        { tier: 'premium', available: false, models: [] },
      ],
    };
    expect(catalogResponseSchema.parse(catalog)).toEqual(catalog);
  });

  it('exige acceptsImages em cada modelo (#83)', () => {
    const catalog = {
      planId: 'free',
      tiers: [
        {
          tier: 'basic',
          available: true,
          models: [{ id: 'm1', name: 'M', indicativeMicropoints: 1, contextTokens: 8000 }],
        },
      ],
    };
    expect(catalogResponseSchema.safeParse(catalog).success).toBe(false);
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
});
