import { bumpFor, COMMIT_TYPES } from './next-version';
import { checkPrTitle, isValidPrTitle } from './pr-title';

describe('isValidPrTitle', () => {
  it('aceita `tipo(#n): descrição` com cada tipo do padrão', () => {
    for (const type of COMMIT_TYPES) {
      const title = `${type}(#117): padroniza títulos de PR`;
      expect(isValidPrTitle(title), title).toBe(true);
    }
  });

  it('aceita o `!` de breaking change depois do escopo', () => {
    expect(isValidPrTitle('feat(#9)!: troca o contrato da API')).toBe(true);
  });

  it.each([
    ['formato de issue', '[Feature] - Botão de assinatura no menu lateral'],
    ['formato de issue (bug)', '[Bug] - Corrige o envio'],
    ['sem escopo', 'feat: adiciona saldo'],
    ['escopo sem #', 'feat(114): adiciona saldo'],
    ['escopo sem número', 'feat(#): adiciona saldo'],
    ['escopo com texto', 'feat(#12a): adiciona saldo'],
    ['escopo que não é issue', 'feat(web): adiciona saldo'],
    ['número começando em zero', 'feat(#012): adiciona saldo'],
    ['sem descrição', 'feat(#12):'],
    ['descrição em branco', 'feat(#12):   '],
    ['sem espaço depois dos dois-pontos', 'feat(#12):adiciona saldo'],
    ['tipo inválido', 'feature(#12): adiciona saldo'],
    ['tipo em maiúsculas', 'Feat(#12): adiciona saldo'],
    ['`!` antes do escopo', 'feat!(#12): troca o contrato'],
    ['espaço antes do escopo', 'feat (#12): adiciona saldo'],
    ['espaço no início', ' feat(#12): adiciona saldo'],
    ['quebra de linha', 'feat(#12): adiciona saldo\nfeat(#13): outro'],
    ['vazio', ''],
  ])('recusa %s: %j', (_, title) => {
    expect(isValidPrTitle(title)).toBe(false);
  });

  it('segue as regras do cálculo de versão: o salto do título é o do commit', () => {
    expect(bumpFor('feat(#9)!: troca o contrato')).toBe('major');
    expect(isValidPrTitle('feat(#9)!: troca o contrato')).toBe(true);
    expect(bumpFor('feat(#9): adiciona')).toBe('minor');
    expect(bumpFor('chore(#9): ajusta')).toBe('patch');
  });
});

describe('checkPrTitle', () => {
  it('título válido: ok, com mensagem em pt-BR', () => {
    expect(checkPrTitle('chore(#117): padronizar títulos de PR')).toEqual({
      ok: true,
      message: 'Título do PR no padrão: chore(#117): padronizar títulos de PR',
    });
  });

  it('título inválido: explica o formato esperado e lista os tipos', () => {
    const result = checkPrTitle('[Feature] - Botão de assinatura');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('[Feature] - Botão de assinatura');
    expect(result.message).toContain('tipo(#N): descrição');
    for (const type of COMMIT_TYPES) expect(result.message).toContain(type);
  });

  it('título ausente é inválido', () => {
    expect(checkPrTitle(undefined).ok).toBe(false);
  });
});
