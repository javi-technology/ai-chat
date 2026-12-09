import { ApiRequestError } from '../../core/api/account-api';
import { chatErrorMessage, formatPoints } from './chat-format';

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

  it('usa a mensagem da API nos 4xx (ex.: RATE_LIMITED)', () => {
    const error = new ApiRequestError('RATE_LIMITED', 'Muitas tentativas em pouco tempo.', 429);
    expect(chatErrorMessage(error, names)).toBe('Muitas tentativas em pouco tempo.');
  });

  it('recusa do bloqueio preventivo mostra a mensagem da API, inclusive no stream', () => {
    const message =
      'Não posso atender a essa solicitação. Posso ajudar com outro assunto permitido.';

    expect(chatErrorMessage(new ApiRequestError('REQUEST_REFUSED', message, 422), names)).toBe(
      message,
    );
    expect(chatErrorMessage(new ApiRequestError('REQUEST_REFUSED', message, 503), names)).toBe(
      message,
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
