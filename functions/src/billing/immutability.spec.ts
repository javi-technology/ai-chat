import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const filePath = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productionFiles(filePath);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [filePath] : [];
  });
}

describe('imutabilidade do ledger (ADR 0001)', () => {
  it('só o módulo billing/ledger.ts conhece o caminho do ledger', () => {
    const filesCitingLedger = productionFiles(ROOT)
      .filter((file) => /\/ledger[/`]|collectionGroup\(/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));

    expect(filesCitingLedger).toEqual(['billing/ledger.ts']);
  });

  it('o módulo do ledger só cria lançamentos, nunca altera nem apaga', () => {
    const source = readFileSync(join(ROOT, 'billing/ledger.ts'), 'utf8');

    expect(source).toContain('tx.create(');
    expect(source).not.toMatch(/\.(set|update|delete)\(/);
  });

  it('só o módulo billing escreve em carteira, reservas e fatores', () => {
    const outsideBilling = productionFiles(ROOT)
      .filter((file) => !relative(ROOT, file).startsWith('billing/'))
      .filter((file) => /wallets\/|reservations|conversionRates/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));

    expect(outsideBilling).toEqual([]);
  });
});
