import { errorLogFields } from './error-log';

describe('errorLogFields', () => {
  it.each([
    ['código próprio', Object.assign(new RangeError('x'), { code: 14 }), 'RangeError', 14],
    [
      'código na causa (fetch)',
      new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } }),
      'TypeError',
      'UND_ERR_SOCKET',
    ],
    ['sem código', new Error('TEXTO'), 'Error', null],
    [
      'código fora do formato',
      Object.assign(new Error('x'), { code: 'frase livre' }),
      'Error',
      null,
    ],
    ['nome fora do formato', Object.assign(new Error('x'), { name: 'frase livre' }), null, null],
    ['não é Error', 'TEXTO', null, null],
    ['null', null, null, null],
  ])('%s: só nome e código, nunca a mensagem', (_name, error, errorName, errorCode) => {
    expect(errorLogFields(error)).toEqual({ errorName, errorCode });
  });
});
