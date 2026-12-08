// Espera os índices compostos e os TTLs do firestore.indexes.json ficarem
// prontos no Firestore (usado pelo workflow de deploy, #48).
// Uso: node functions/scripts/wait-firestore-indexes.ts firestore.indexes.json
// O token vem de `gcloud auth print-access-token` e nunca é impresso.
// Prazo e intervalo: INDEX_WAIT_TIMEOUT_SECONDS (padrão 1200) e
// INDEX_WAIT_INTERVAL_SECONDS (padrão 15).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  evaluateReadiness,
  fetchFirestoreIndexState,
  waitForReadiness,
  type IndexConfigFile,
} from '../src/ops/firestore-indexes.ts';

const configPath = process.argv[2] ?? 'firestore.indexes.json';
const projectId = process.env['FIREBASE_PROJECT'] ?? 'aichat-a7bbe';
const databaseId = process.env['FIRESTORE_DATABASE'] ?? '(default)';
const timeoutMs = Number(process.env['INDEX_WAIT_TIMEOUT_SECONDS'] ?? '1200') * 1000;
const intervalMs = Number(process.env['INDEX_WAIT_INTERVAL_SECONDS'] ?? '15') * 1000;

const config = JSON.parse(readFileSync(configPath, 'utf8')) as IndexConfigFile;

function accessToken(): string {
  return execFileSync('gcloud', ['auth', 'print-access-token'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

try {
  await waitForReadiness({
    check: async () => {
      const state = await fetchFirestoreIndexState({
        projectId,
        databaseId,
        config,
        accessToken: accessToken(),
        fetch,
      });
      return evaluateReadiness(config, state.indexes, state.ttlFields);
    },
    timeoutMs,
    intervalMs,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => {
      console.info(line);
    },
  });
} catch (error) {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
