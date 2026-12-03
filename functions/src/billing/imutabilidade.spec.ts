import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const RAIZ = resolve(__dirname, '..');

function arquivosDeProducao(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entrada) => {
    const caminho = join(dir, entrada.name);
    if (entrada.isDirectory()) return entrada.name === 'testes' ? [] : arquivosDeProducao(caminho);
    return entrada.name.endsWith('.ts') && !entrada.name.endsWith('.spec.ts') ? [caminho] : [];
  });
}

describe('imutabilidade do ledger (ADR 0001)', () => {
  it('só o módulo billing/ledger.ts conhece o caminho do ledger', () => {
    const queCitamOLedger = arquivosDeProducao(RAIZ)
      .filter((arquivo) => /\/ledger[/`]|collectionGroup\(/.test(readFileSync(arquivo, 'utf8')))
      .map((arquivo) => relative(RAIZ, arquivo));

    expect(queCitamOLedger).toEqual(['billing/ledger.ts']);
  });

  it('o módulo do ledger só cria lançamentos, nunca altera nem apaga', () => {
    const fonte = readFileSync(join(RAIZ, 'billing/ledger.ts'), 'utf8');

    expect(fonte).toContain('tx.create(');
    expect(fonte).not.toMatch(/\.(set|update|delete)\(/);
  });

  it('só o módulo billing escreve em carteira, reservas e fatores', () => {
    const foraDoBilling = arquivosDeProducao(RAIZ)
      .filter((arquivo) => !relative(RAIZ, arquivo).startsWith('billing/'))
      .filter((arquivo) =>
        /wallets\/|reservations|conversionRates/.test(readFileSync(arquivo, 'utf8')),
      )
      .map((arquivo) => relative(RAIZ, arquivo));

    expect(foraDoBilling).toEqual([]);
  });
});
