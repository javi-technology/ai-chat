import type { Firestore } from 'firebase-admin/firestore';
import { LUNA_TIER } from '../ops/basic-tier-catalog.ts';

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
  // fator) e Pro 16.000 pts/mês (16.000.000.000 µpts). Preços da #10 (R$ 30 e
  // R$ 90; anual pelo preço de 10 meses); o acúmulo dá validade de 3 meses e teto de 2× aos pagos.
  // Modelos de cada plano, um por marca (#92). O id é o do `models/{id}`.
  'plans/free': {
    maxTokens: 1024,
    contextTokens: 4000,
    allowanceNanoUsd: 10_500_525,
    models: {
      claude: 'claude-haiku-5-5',
      gpt: 'gpt-4-1-nano',
      // #125: o Gemini 2.5 Flash Lite não tem endpoint ZDR na OpenRouter; o
      // Free usa o mesmo Gemini do Plus (cerca de 2,86 pts por mensagem).
      gemini: 'gemini-3-1-flash-lite',
    },
    label: 'Free',
    priceBrlCents: 0,
    annualPriceBrlCents: 0,
    accumulation: null,
  },
  'plans/plus': {
    maxTokens: 2048,
    contextTokens: 16_000,
    allowanceNanoUsd: 1_750_087_505,
    models: {
      claude: 'claude-haiku-5-5',
      // #146: no lugar do GPT-4.1 Mini, que a OpenRouter desativa em 14/01/2027.
      gpt: 'gpt-6-luna',
      gemini: 'gemini-3-1-flash-lite',
    },
    label: 'Plus',
    priceBrlCents: 3000,
    annualPriceBrlCents: 30_000,
    accumulation: { validityMonths: 3, capMultiplier: 2 },
  },
  'plans/pro': {
    maxTokens: 8192,
    contextTokens: 64_000,
    allowanceNanoUsd: 5_600_280_014,
    models: {
      claude: 'claude-opus-5-5',
      gpt: 'gpt-6-3-astra',
      gemini: 'gemini-4-neon',
    },
    label: 'Pro',
    priceBrlCents: 9000,
    annualPriceBrlCents: 90_000,
    accumulation: { validityMonths: 3, capMultiplier: 2 },
  },
  // Preço por milhão de tokens em nano-USD (US$ 1/M = 1e9), contexto e
  // `architecture.input_modalities` conferidos em GET /api/v1/models (#92).
  'models/claude-haiku-5-5': {
    openrouterId: 'anthropic/claude-haiku-5.5',
    name: 'Claude Haiku 5.5',
    tier: 'basic',
    contextTokens: 1_000_000,
    promptNanoUsdPerMTokens: 100_000_000,
    completionNanoUsdPerMTokens: 500_000_000,
    inputModalities: ['text', 'image', 'file'],
  },
  'models/gpt-4-1-nano': {
    openrouterId: 'openai/gpt-4.1-nano',
    name: 'GPT-4.1 Nano',
    tier: 'basic',
    contextTokens: 1_047_576,
    promptNanoUsdPerMTokens: 100_000_000,
    completionNanoUsdPerMTokens: 400_000_000,
    inputModalities: ['image', 'text', 'file'],
  },
  'models/gpt-6-luna': {
    openrouterId: 'openai/gpt-6-luna',
    name: 'GPT-6 Luna',
    tier: LUNA_TIER,
    contextTokens: 1_050_000,
    promptNanoUsdPerMTokens: 100_000_000,
    completionNanoUsdPerMTokens: 500_000_000,
    inputModalities: ['file', 'image', 'text'],
  },
  'models/gemini-3-1-flash-lite': {
    openrouterId: 'google/gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash Lite',
    // #146: mesma faixa do Haiku e do Nano, para servir de reserva no Free (#131).
    tier: 'basic',
    contextTokens: 1_048_576,
    promptNanoUsdPerMTokens: 250_000_000,
    completionNanoUsdPerMTokens: 1_500_000_000,
    inputModalities: ['text', 'image', 'video', 'file', 'audio'],
    imageNanoUsdPerImage: 250,
  },
  'models/claude-opus-5-5': {
    openrouterId: 'anthropic/claude-opus-5.5',
    name: 'Claude Opus 5.5',
    tier: 'premium',
    contextTokens: 1_000_000,
    promptNanoUsdPerMTokens: 4_000_000_000,
    completionNanoUsdPerMTokens: 20_000_000_000,
    inputModalities: ['text', 'image', 'file'],
  },
  // Decisão do Vinicius (#92): o GPT-6.3 Astra no lugar do 6.2, com o mesmo preço.
  'models/gpt-6-3-astra': {
    openrouterId: 'openai/gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    tier: 'premium',
    contextTokens: 1_050_000,
    promptNanoUsdPerMTokens: 8_000_000_000,
    completionNanoUsdPerMTokens: 40_000_000_000,
    inputModalities: ['file', 'image', 'text', 'audio'],
  },
  'models/gemini-4-neon': {
    openrouterId: 'google/gemini-4-neon',
    name: 'Gemini 4 Neon',
    tier: 'premium',
    contextTokens: 1_048_576,
    promptNanoUsdPerMTokens: 3_000_000_000,
    completionNanoUsdPerMTokens: 15_000_000_000,
    inputModalities: ['audio', 'file', 'image', 'text', 'video'],
    imageNanoUsdPerImage: 3000,
  },
  // Geração de imagem (#126), em todos os planos; fora de `plans/{id}.models`.
  'models/gemini-3-1-flash-lite-image': {
    openrouterId: 'google/gemini-3.1-flash-lite-image',
    name: 'Gemini 3.1 Flash Lite Image',
    tier: 'basic',
    contextTokens: 65_536,
    promptNanoUsdPerMTokens: 250_000_000,
    completionNanoUsdPerMTokens: 1_500_000_000,
    inputModalities: ['image', 'text'],
    outputModalities: ['image', 'text'],
    imageOutputNanoUsdPerMTokens: 30_000_000_000,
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
