// Catálogo da #146: passa o models/gemini-3-1-flash-lite para a faixa basic
// (reserva no Free, #131), cria ou corrige o models/gpt-6-luna e troca o
// gpt-4-1-mini por ele em plans/plus.models.gpt (a OpenRouter desativa o
// GPT-4.1 Mini em 14/01/2027). Aborta se o estado atual não for o
// esperado ou se o app não conseguir ler algum dos documentos no estado final.
// Simulação (mostra o estado atual e o que mudaria; lê o projeto informado):
//   node functions/scripts/update-basic-tier-catalog.ts --project aichat-a7bbe
// Aplicar (credenciais do gcloud de quem opera; nunca roda no CI; só depois do
// deploy da #131 e da confirmação do dono):
//   node functions/scripts/update-basic-tier-catalog.ts --apply --project aichat-a7bbe
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  applyCatalogChanges,
  catalogChanges,
  readCatalogState,
  show,
} from '../src/ops/basic-tier-catalog.ts';
import { parsePlanPriceArgs } from '../src/ops/plan-prices.ts';

async function main(): Promise<void> {
  const { apply, projectId } = parsePlanPriceArgs(process.argv.slice(2));
  if (projectId === null) {
    throw new Error('informe --project <id>; a simulação lê o catálogo do projeto.');
  }

  const db = getFirestore(initializeApp({ projectId }));
  const read = await readCatalogState(db);
  console.info(`Estado atual em ${projectId}:`);
  for (const [path, doc] of read.docs) console.info(`  ${path}: ${show(doc.data())}`);

  const changes = catalogChanges(read.state);
  if (changes.length === 0) {
    console.info('Catálogo já atualizado: nada a gravar.');
    return;
  }
  console.info('Mudanças previstas:');
  for (const { path, kind, from, fields } of changes) {
    console.info(`  ${path} (${kind === 'create' ? 'criar' : 'atualizar'})`);
    for (const [field, value] of Object.entries(fields)) {
      console.info(`    ${field}: ${show(from[field])} → ${show(value)}`);
    }
  }
  if (!apply) {
    console.info('Simulação: nada gravado. Use --apply --project <id> para gravar.');
    return;
  }
  await applyCatalogChanges(db, read, changes);
  console.info(`Catálogo atualizado em ${projectId}.`);
}

try {
  await main();
} catch (error) {
  console.error(
    `Abortado, nada gravado: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
