// Confere o título do PR (workflow "Título do PR", #117), lido da variável de
// ambiente PR_TITLE, em `tipo(#N): descrição`. Sai com 1 e uma anotação de
// erro quando está fora do padrão. Sem dependências: roda sem `npm ci`.
// Uso: PR_TITLE="feat(#12): adiciona saldo" node functions/scripts/check-pr-title.ts
import { appendFileSync } from 'node:fs';
import { checkPrTitle } from '../src/ops/pr-title.ts';

const { ok, message } = checkPrTitle(process.env['PR_TITLE']);
const summary = process.env['GITHUB_STEP_SUMMARY'];
if (summary) appendFileSync(summary, `${message}\n`);
if (ok) {
  console.log(message);
} else {
  // Comando de workflow: `%`, CR e LF precisam ser escapados.
  const escaped = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::error title=Título do PR::${escaped}`);
  process.exitCode = 1;
}
