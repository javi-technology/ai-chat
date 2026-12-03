import { TermsAcceptance } from './terms-acceptance';

describe('TermsAcceptance', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('lembra o aceite feito no cadastro até o perfil ser criado', () => {
    const terms = new TermsAcceptance();

    terms.markPending('ana');

    expect(terms.isPending('ana')).toBe(true);
    expect(terms.isPending('bia')).toBe(false);
    terms.clear('ana');
    expect(terms.isPending('ana')).toBe(false);
  });

  it('trata armazenamento indisponível como sem aceite pendente', () => {
    const terms = new TermsAcceptance();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });

    expect(() => {
      terms.markPending('ana');
    }).not.toThrow();
    expect(terms.isPending('ana')).toBe(false);
    vi.restoreAllMocks();
  });
});
