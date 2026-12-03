import { ApiRequestError } from './account-api';
import { apiErrorMessage } from './api-error-message';

describe('apiErrorMessage', () => {
  it('usa a mensagem da API', () => {
    expect(apiErrorMessage(new ApiRequestError('RATE_LIMITED', 'Muitas solicitações.', 429))).toBe(
      'Muitas solicitações.',
    );
  });

  it('usa mensagem genérica para erro desconhecido', () => {
    expect(apiErrorMessage(new Error('x'))).toBe('Não foi possível concluir. Tente de novo.');
  });
});
