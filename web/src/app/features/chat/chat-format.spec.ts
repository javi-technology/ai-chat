import type { Brand } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import {
  chatErrorMessage,
  fallbackNotice,
  formatDate,
  formatPoints,
  freeImagesLeftText,
  freeImagesAnnouncement,
  freeImagesGoneText,
  pointsText,
  imageErrorMessage,
  imageStreamErrorMessage,
  optionLabels,
  streamErrorMessage,
} from './chat-format';

describe('imagens grátis do dia (#151)', () => {
  it('quantas restam hoje, com singular e plural', () => {
    expect(freeImagesLeftText(5)).toBe('5 imagens grátis hoje.');
    expect(freeImagesLeftText(2)).toBe('2 imagens grátis hoje.');
    expect(freeImagesLeftText(1)).toBe('1 imagem grátis hoje.');
  });

  it('as do dia acabaram, pelo limite', () => {
    expect(freeImagesGoneText(5)).toBe('As 5 imagens grátis de hoje acabaram.');
    expect(freeImagesGoneText(1)).toBe('A imagem grátis de hoje acabou.');
  });

  it('anúncio do leitor de tela depois de uma grátis entregue', () => {
    expect(freeImagesAnnouncement(4)).toBe('Restam 4 imagens grátis hoje.');
    expect(freeImagesAnnouncement(1)).toBe('Resta 1 imagem grátis hoje.');
    expect(freeImagesAnnouncement(0)).toBe('As imagens grátis de hoje acabaram.');
  });
});

describe('pointsText (#151)', () => {
  it('um ponto exato no singular, por extenso; o resto com a unidade pedida', () => {
    expect(pointsText(1_000_000)).toBe('1 ponto');
    expect(pointsText(1_000_000, 'pts')).toBe('1 ponto');
    expect(pointsText(1_500_000, 'pts')).toBe('1,5 pts');
    expect(pointsText(0)).toBe('0 pontos');
    expect(pointsText(2_000_000)).toBe('2 pontos');
  });
});

describe('formatPoints', () => {
  it('mostra pontos com até duas casas em pt-BR', () => {
    expect(formatPoints(1_500_000)).toBe('1,5');
    expect(formatPoints(12_345_678_000)).toBe('12.345,68');
  });

  it('arredonda para cima o que não chega a 0,01 (nunca mostra 0 para custo)', () => {
    expect(formatPoints(1)).toBe('0,01');
    expect(formatPoints(0)).toBe('0');
  });
});

describe('formatDate (#91)', () => {
  it('data dd/mm/aaaa no fuso de São Paulo', () => {
    expect(formatDate(new Date('2027-03-05T15:00:00Z'))).toBe('05/03/2027');
    // 02:00 UTC de 06/03 ainda é 05/03 em São Paulo.
    expect(formatDate(new Date('2027-03-06T02:00:00Z'))).toBe('05/03/2027');
  });
});

describe('chatErrorMessage', () => {
  const names = new Map([['m0', 'Modelo Barato']]);

  it('saldo insuficiente com alternativa: só sugere o modelo mais barato, com a lista', () => {
    const error = new ApiRequestError(
      'INSUFFICIENT_BALANCE',
      'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
      402,
      { alternativeModels: ['m0', 'desconhecido'] },
    );
    expect(chatErrorMessage(error, names)).toBe(
      'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato: Modelo Barato.',
    );
  });

  it('sem alternativa, só avisa que nenhum modelo cabe (sem sugerir modelo mais barato)', () => {
    const error = new ApiRequestError(
      'INSUFFICIENT_BALANCE',
      'Saldo insuficiente para esta mensagem. Escolha um modelo mais barato.',
      402,
      { alternativeModels: ['desconhecido'], topupAvailable: false },
    );
    expect(chatErrorMessage(error, names)).toBe('Nenhum modelo cabe no seu saldo agora.');
  });

  it('sem alternativa e com recarga disponível, orienta a recarregar', () => {
    const error = new ApiRequestError('INSUFFICIENT_BALANCE', 'Saldo insuficiente.', 402, {
      alternativeModels: [],
      topupAvailable: true,
    });
    expect(chatErrorMessage(error, names)).toBe(
      'Nenhum modelo cabe no seu saldo agora. Faça uma recarga para continuar.',
    );
  });

  it.each([
    [{ alternativeModels: ['m0'] }, ' Escolha um modelo mais barato: Modelo Barato.'],
    [{ alternativeModels: [], topupAvailable: true }, ' Faça uma recarga para continuar.'],
    [{ alternativeModels: [], topupAvailable: false }, ''],
  ])('com a franquia do Free parada (#132), o 402 fala do saldo pago: %j', (details, end) => {
    const error = new ApiRequestError('INSUFFICIENT_BALANCE', 'x', 402, {
      ...details,
      paidOnly: true,
    });
    expect(chatErrorMessage(error, names)).toBe(`Seu saldo pago não cobre esta mensagem.${end}`);
  });

  it('com a franquia do Free parada (#132), o 402 da imagem usa a mensagem da API', () => {
    const message = 'Seu saldo pago não cobre esta imagem. Recarregue para gerar.';
    const error = new ApiRequestError('INSUFFICIENT_BALANCE', message, 402, {
      alternativeModels: [],
      topupAvailable: true,
      paidOnly: true,
    });
    expect(imageErrorMessage(error, names)).toBe(
      `A imagem não foi gerada e nada foi cobrado. ${message}`,
    );
  });

  it('usa a mensagem da API nos 4xx (ex.: RATE_LIMITED)', () => {
    const error = new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429);
    expect(chatErrorMessage(error, names)).toBe('Muitas tentativas em pouco tempo.');
  });

  it('muitos pedidos ao mesmo tempo é passageiro: pede para esperar segundos (#131)', () => {
    const text = 'O chat está com muitos pedidos agora. Espere alguns segundos e tente de novo.';
    expect(chatErrorMessage(new ApiRequestError('SERVICE_BUSY', 'genérica', 503), names)).toBe(
      text,
    );
    expect(imageErrorMessage(new ApiRequestError('SERVICE_BUSY', 'genérica', 503), names)).toBe(
      `A imagem não foi gerada e nada foi cobrado. ${text}`,
    );
  });

  it('indisponibilidade tem mensagem própria em pt-BR', () => {
    expect(chatErrorMessage(new ApiRequestError('MODEL_UNAVAILABLE', 'x', 503), names)).toBe(
      'Este modelo está indisponível no momento. Escolha outro modelo.',
    );
    expect(chatErrorMessage(new ApiRequestError('PLAN_UNAVAILABLE', 'x', 503), names)).toBe(
      'O chat está indisponível no momento. Tente de novo em alguns minutos.',
    );
    expect(chatErrorMessage(new Error('?'), names)).toBe(
      'O chat está indisponível no momento. Tente de novo em alguns minutos.',
    );
  });
});

describe('verificação de segurança (#57)', () => {
  const names = new Map<string, string>();
  const refusal = 'Não posso atender a essa solicitação. Posso ajudar com outro assunto permitido.';

  it.each(['REQUEST_REFUSED', 'TOO_MANY_REFUSALS', 'SAFETY_DAILY_LIMIT', 'CONTEXT_TOO_LONG'])(
    'erro %s no stream mostra a mensagem da API',
    (code) => {
      expect(streamErrorMessage(code, refusal, names)).toBe(refusal);
    },
  );

  it('verificação indisponível tem mensagem própria, no stream e antes dele', () => {
    const text = 'Não foi possível verificar esta mensagem agora. Tente de novo em alguns minutos.';
    expect(streamErrorMessage('SAFETY_UNAVAILABLE', 'genérica', names)).toBe(text);
    expect(
      chatErrorMessage(new ApiRequestError('SAFETY_UNAVAILABLE', 'genérica', 503), names),
    ).toBe(text);
  });

  it('demais erros do stream seguem a regra dos 5xx', () => {
    expect(streamErrorMessage('MODEL_UNAVAILABLE', 'x', names)).toBe(
      'Este modelo está indisponível no momento. Escolha outro modelo.',
    );
    expect(streamErrorMessage('INTERNAL', 'detalhe interno', names)).toBe(
      'O chat está indisponível no momento. Tente de novo em alguns minutos.',
    );
  });
});

describe('optionLabels (#102)', () => {
  const option = (id: string, brand: Brand, indicativeMicropoints: number) => ({
    id,
    brand,
    indicativeMicropoints,
  });
  const labels = (...models: ReturnType<typeof option>[]) =>
    [...optionLabels(models).values()].map(({ points, qualifier }) =>
      qualifier ? `${points} ${qualifier}` : points,
    );

  it('sem empate na marca, usa o custo de sempre', () => {
    expect(labels(option('a', 'claude', 39_998_000), option('b', 'claude', 999_950))).toEqual([
      '40',
      '1',
    ]);
  });

  it('empate só no valor formatado: usa as casas que bastam para separar', () => {
    expect(labels(option('a', 'claude', 10_000_000), option('b', 'claude', 9_996_000))).toEqual([
      '10',
      '9,996',
    ]);
    expect(labels(option('a', 'gpt', 1_000_000), option('b', 'gpt', 999_999))).toEqual([
      '1',
      '0,999999',
    ]);
  });

  it('só as opções empatadas ganham casas; mesmo custo em outra marca não é empate', () => {
    expect(
      labels(
        option('a', 'gpt', 20_000_000),
        option('b', 'gpt', 9_999_000),
        option('c', 'gpt', 9_996_000),
        option('d', 'gemini', 9_996_000),
      ),
    ).toEqual(['20', '9,999', '9,996', '10']);
  });

  it('custos exatos diferentes nunca têm o mesmo rótulo na marca', () => {
    const costs = [10_010_000, 10_001_000, 10_000_001, 10_000_000, 9_999_999, 9_996_000, 9_990_001];
    for (const a of costs)
      for (const b of costs)
        for (const c of costs) {
          const unique = [...new Set([a, b, c])];
          const result = labels(...unique.map((cost) => option(String(cost), 'gpt', cost)));
          expect(new Set(result).size, unique.join()).toBe(unique.length);
        }
  });

  it('custo exato igual: só a primeira, do plano mais alto, é a mais avançada', () => {
    expect(labels(option('a', 'claude', 10_000_000), option('b', 'claude', 10_000_000))).toEqual([
      '10 Mais avançada',
      '10',
    ]);
  });

  it('empate exato e de arredondamento juntos: separa pelos dois', () => {
    expect(
      labels(
        option('a', 'gpt', 10_000_000),
        option('b', 'gpt', 9_996_000),
        option('c', 'gpt', 9_996_000),
      ),
    ).toEqual(['10', '9,996 Mais avançada', '9,996']);
  });

  it('três opções de custo exato igual: mais avançada, intermediária e a última sem nada', () => {
    const tie = ['a', 'b', 'c'].map((id) => option(id, 'gpt', 10_000_000));
    expect(labels(...tie)).toEqual(['10 Mais avançada', '10 Intermediária', '10']);
  });
});

describe('mensagens da geração de imagem (#126)', () => {
  const names = new Map<string, string>();

  it('resposta da API antes do start abre com o texto da Ateliê (#152), sem repetir', () => {
    expect(
      imageErrorMessage(
        new ApiRequestError('TOO_MANY_STREAMS', 'Aguarde uma resposta.', 429),
        names,
      ),
    ).toBe('A imagem não foi gerada e nada foi cobrado. Aguarde uma resposta.');
    expect(
      imageErrorMessage(
        new ApiRequestError(
          'IMAGE_GENERATION_TIMEOUT',
          'Demorou. Nada foi cobrado. Tente de novo.',
          504,
        ),
        names,
      ),
    ).toBe('A imagem não foi gerada e nada foi cobrado. Demorou. Tente de novo.');
  });

  it('falha de rede antes do start: pede para conferir a conversa, sem garantir nada', () => {
    const network = imageErrorMessage(
      new ApiRequestError('NETWORK_ERROR', 'Sem conexão.', 0),
      names,
    );
    expect(network).toBe(
      'Não foi possível confirmar o envio. Confira a conversa antes de tentar de novo.',
    );
    expect(imageErrorMessage(new TypeError('Failed to fetch'), names)).toBe(network);
  });

  it('erro no stream: abre com o texto da Ateliê (#152); moderação e o resto como antes', () => {
    expect(imageStreamErrorMessage('CONTENT_BLOCKED', 'x', names)).toBe(
      'A imagem não foi gerada e nada foi cobrado. Não foi possível gerar esta imagem. Tente descrever de outro jeito.',
    );
    expect(
      imageStreamErrorMessage('IMAGE_NOT_GENERATED', 'Sem imagem. Nada foi cobrado.', names),
    ).toBe('A imagem não foi gerada e nada foi cobrado. Sem imagem.');
    const internal = imageStreamErrorMessage('INTERNAL', 'detalhe interno', names);
    expect(internal).not.toContain('detalhe interno');
    expect(internal.startsWith('A imagem não foi gerada e nada foi cobrado.')).toBe(true);
  });
});

describe('fallbackNotice (#131)', () => {
  it('marcas diferentes: diz qual não respondeu e de qual é a resposta', () => {
    expect(fallbackNotice({ requested: 'gpt', served: 'claude' })).toBe(
      'O modelo que você escolheu (GPT) não respondeu. Esta resposta é do Claude e foi cobrada pelo preço dele.',
    );
  });

  it('mesma marca: diz que foi outro modelo dela', () => {
    expect(fallbackNotice({ requested: 'gpt', served: 'gpt' })).toBe(
      'O modelo que você escolheu (GPT) não respondeu. Esta resposta é de outro modelo GPT e foi cobrada pelo preço dele.',
    );
  });
});
