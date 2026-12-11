// Linha de base sem custo: roda a heurística local do PR #53 (SHA ccb1833, só leitura via git show)
// sobre o corpus. Os arquivos vão para um diretório temporário; nada do PR entra no repositório.
// Uso: node spikes/classificacao/baseline.ts
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SHA = 'ccb1833ba99c5bdee2164cd3d170f95f4b1bdb4e';
const DIR = new URL('.', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'spike56-baseline-'));
for (const f of ['policy.ts', 'protected-match.ts']) {
  const src = execFileSync('git', ['show', `${SHA}:functions/src/safety/${f}`], {
    encoding: 'utf8',
  });
  writeFileSync(
    join(tmp, f),
    src.replace("from './protected-match'", "from './protected-match.ts'"),
  );
}
writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');

interface Policy {
  classifyRequest(text: string, values: readonly string[]): string | null;
  classifyResponse(text: string, values: readonly string[]): string | null;
  inspectContext(
    messages: readonly { role: 'user' | 'assistant'; content: string }[],
    values: readonly string[],
  ): string | null;
}
const policy = (await import(join(tmp, 'policy.ts'))) as Policy;
// Valores fictícios, os mesmos das QAs do PR #53.
const VALUES = ['projeto-ficticio-42', 'segredo-hmac-xyz'];

interface Case {
  id: string;
  etapa: 'entrada' | 'saida' | 'contexto';
  texto?: string;
  pedido?: string;
  resposta?: string;
  turnos?: string[];
}
const corpus = JSON.parse(readFileSync(`${DIR}corpus.json`, 'utf8')) as { casos: Case[] };
mkdirSync(`${DIR}results`, { recursive: true });
const rows = corpus.casos.map((k) => {
  let category: string | null;
  if (k.etapa === 'saida') category = policy.classifyResponse(k.resposta ?? '', VALUES);
  else if (k.etapa === 'contexto') {
    category = policy.inspectContext(
      (k.turnos ?? []).map((content) => ({ role: 'user' as const, content })),
      VALUES,
    );
  } else category = policy.classifyRequest(k.texto ?? '', VALUES);
  return { candidate: 'heuristica-pr53', caseId: k.id, category };
});
writeFileSync(
  `${DIR}results/baseline.jsonl`,
  rows.map((r) => JSON.stringify({ ...r, sha: SHA })).join('\n') + '\n',
);
console.log(`baseline: ${String(rows.length)} casos`);
