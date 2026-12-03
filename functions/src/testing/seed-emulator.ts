import type { Firestore } from 'firebase-admin/firestore';

/**
 * Documentos que a operação cria em produção, com valores **só para
 * desenvolvimento** no emulador. `max_tokens`, contexto e franquia seguem a
 * proposta do bloco 3 (`docs/opcoes-bloco-3-planos.md`), ainda não decidida;
 * os preços dos modelos são aproximados. Nunca rode em produção.
 */
const DOCUMENTS: Readonly<Record<string, Record<string, unknown>>> = {
  'config/billing': { conversionRateId: 'dev' },
  // Fator decidido no bloco 1 (#7).
  'conversionRates/dev': { pointsPerUsd: 2857 },
  'config/legal': { termsVersion: 'dev', privacyVersion: 'dev' },
  // Free: ~30 mensagens típicas do Básico por dia (350 µUSD cada).
  'plans/free': {
    maxTokens: 512,
    contextTokens: 8000,
    allowanceNanoUsd: 10_500_000,
    tiers: ['basic'],
  },
  'plans/plus': {
    maxTokens: 1024,
    contextTokens: 32_000,
    allowanceNanoUsd: 1_880_000_000,
    tiers: ['basic', 'standard'],
  },
  'plans/pro': {
    maxTokens: 4096,
    contextTokens: 128_000,
    allowanceNanoUsd: 5_660_000_000,
    tiers: ['basic', 'standard', 'advanced', 'premium'],
  },
  // Preço por milhão de tokens em nano-USD (US$ 1/M = 1e9).
  'models/dev-llama-3-1-8b': {
    openrouterId: 'meta-llama/llama-3.1-8b-instruct',
    name: 'Llama 3.1 8B',
    tier: 'basic',
    contextTokens: 128_000,
    promptNanoUsdPerMTokens: 20_000_000,
    completionNanoUsdPerMTokens: 50_000_000,
  },
  'models/dev-gpt-4o-mini': {
    openrouterId: 'openai/gpt-4o-mini',
    name: 'GPT-4o mini',
    tier: 'basic',
    contextTokens: 128_000,
    promptNanoUsdPerMTokens: 150_000_000,
    completionNanoUsdPerMTokens: 600_000_000,
  },
  'models/dev-gemini-2-5-flash': {
    openrouterId: 'google/gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    tier: 'standard',
    contextTokens: 1_000_000,
    promptNanoUsdPerMTokens: 300_000_000,
    completionNanoUsdPerMTokens: 2_500_000_000,
  },
};

/** Grava os documentos de desenvolvimento; recusa sem `FIRESTORE_EMULATOR_HOST`. */
export async function seedEmulator(
  db: Firestore,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  if (!env['FIRESTORE_EMULATOR_HOST']) {
    throw new Error('Seed só roda contra o emulador do Firestore (FIRESTORE_EMULATOR_HOST).');
  }
  for (const [path, data] of Object.entries(DOCUMENTS)) {
    await db.doc(path).set(data);
  }
}
