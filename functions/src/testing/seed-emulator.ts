import type { Firestore } from 'firebase-admin/firestore';

/**
 * Documentos que a operação cria em produção, com valores **só para
 * desenvolvimento** no emulador. `max_tokens` e contexto seguem o bloco 3;
 * os preços dos modelos são aproximados. Nunca rode em produção.
 */
const DOCUMENTS: Readonly<Record<string, Record<string, unknown>>> = {
  'config/billing': { conversionRateId: 'dev' },
  // Fator decidido no bloco 1 (#7).
  'conversionRates/dev': { pointsPerUsd: 2857 },
  'config/legal': { termsVersion: 'dev', privacyVersion: 'dev' },
  // Classificador de segurança (#57): preço do gpt-oss-safeguard-20b no Bedrock
  // (spike #56) e o limite diário da chave dedicada decidido pelo dono.
  'config/safety': {
    promptNanoUsdPerMTokens: 70_000_000,
    completionNanoUsdPerMTokens: 200_000_000,
    providerKeyDailyLimitUsd: 10,
  },
  // Planos da #91 (definições em PLAN_DEFINITIONS, `@ai-chat/shared`). A
  // franquia em nano-USD é a menor que dá os pontos do plano pelo fator 2857:
  // Free 30 pts/dia (ceil(10.500.525 × 2857 / 1000) = 30.000.000 µpts), Plus
  // 5.000 pts/mês (5.000.000.002 µpts: 5.000 pts exatos não existem nesse
  // fator) e Pro 16.000 pts/mês (16.000.000.000 µpts). Rótulo e preço são só
  // exibição; o acúmulo dá validade de 3 meses e teto de 2× aos pagos.
  'plans/free': {
    maxTokens: 1024,
    contextTokens: 4000,
    allowanceNanoUsd: 10_500_525,
    tiers: ['basic'],
    label: 'Free',
    priceBrlCents: 0,
    accumulation: null,
  },
  'plans/plus': {
    maxTokens: 2048,
    contextTokens: 16_000,
    allowanceNanoUsd: 1_750_087_505,
    tiers: ['basic', 'standard'],
    label: 'Plus',
    priceBrlCents: 2000,
    accumulation: { validityMonths: 3, capMultiplier: 2 },
  },
  'plans/pro': {
    maxTokens: 8192,
    contextTokens: 64_000,
    allowanceNanoUsd: 5_600_280_014,
    tiers: ['basic', 'standard', 'advanced', 'premium'],
    label: 'Pro',
    priceBrlCents: 8000,
    accumulation: { validityMonths: 3, capMultiplier: 2 },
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
    // `architecture.input_modalities` da OpenRouter (#83): aceita imagem.
    inputModalities: ['text', 'image', 'file'],
  },
  'models/dev-gemini-2-5-flash': {
    openrouterId: 'google/gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    tier: 'standard',
    contextTokens: 1_000_000,
    promptNanoUsdPerMTokens: 300_000_000,
    completionNanoUsdPerMTokens: 2_500_000_000,
    inputModalities: ['text', 'image', 'file', 'audio', 'video'],
  },
  // Modelo de visão da conversão de imagem em texto para modelo sem visão
  // (#85), valor inicial decidido pelo dono.
  'models/dev-gemini-2-5-flash-lite': {
    openrouterId: 'google/gemini-2.5-flash-lite',
    name: 'Gemini 2.5 Flash-Lite',
    tier: 'basic',
    contextTokens: 1_000_000,
    promptNanoUsdPerMTokens: 100_000_000,
    completionNanoUsdPerMTokens: 400_000_000,
    inputModalities: ['text', 'image', 'file', 'audio', 'video'],
  },
  'config/imageDescription': { modelId: 'dev-gemini-2-5-flash-lite' },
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
