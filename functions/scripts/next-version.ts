// Calcula a versão semântica do commit atual (job "Calcular versão" do
// CI/CD, #66) e a grava em GITHUB_OUTPUT como `version` (X.Y.Z) e `tag`
// (vX.Y.Z). Precisa do histórico completo e das tags (fetch-depth: 0).
// Uso: node functions/scripts/next-version.ts
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolveVersion } from '../src/ops/next-version.ts';

const version = resolveVersion((args) => execFileSync('git', args, { encoding: 'utf8' }));
const output = process.env['GITHUB_OUTPUT'];
if (output) appendFileSync(output, `version=${version}\ntag=v${version}\n`);
console.log(`Versão calculada: v${version}`);
