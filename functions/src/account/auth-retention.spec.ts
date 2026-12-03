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

describe('login compartilhado (decisão da #8)', () => {
  it('nenhum código de produção remove usuário do Firebase Auth', () => {
    const offenders = productionFiles(ROOT)
      .filter((file) => /deleteUsers?\b|deleteAuthUser/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));

    expect(offenders).toEqual([]);
  });
});
