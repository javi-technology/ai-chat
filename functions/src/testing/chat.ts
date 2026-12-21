import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { estimateContextTokens, type PlanId } from '@ai-chat/shared';
import { fakeGateway, type FakeGateway } from './stripe';
import { createApp } from '../app';
import { GENERATOR_POLICY } from '../safety/policy';
import { fakeIdToken, fakeVerifyIdToken } from './auth';
import { seedConversionRate, testUid } from './firestore';
import { seedSafetyConfig } from './safety';
import { testImageStore } from './storage';
import type { ImageStore } from '../storage/image-store';

/** Plano de teste: valores só para as contas dos testes, não os de produção. */
export const TEST_PLAN = {
  maxTokens: 100,
  contextTokens: 1000,
  allowanceNanoUsd: 1_000_000,
};

/** Modelo de teste: 1 nUSD por token de entrada e 2 por token de saída. */
export function testModel(overrides: Record<string, unknown> = {}) {
  return {
    openrouterId: 'vendor/basic-model',
    name: 'Modelo Básico',
    tier: 'basic',
    contextTokens: 128_000,
    promptNanoUsdPerMTokens: 1_000_000,
    completionNanoUsdPerMTokens: 2_000_000,
    ...overrides,
  };
}

/**
 * Custo do provedor (USD) em que o usuário paga `chargedNanoUsd`: o resto é a
 * política de sistema, absorvida pelo produto (#57), no preço do `testModel`.
 */
export function userCostUsd(chargedNanoUsd: number): number {
  return (estimateContextTokens([GENERATOR_POLICY]) + chargedNanoUsd) / 1e9;
}

/**
 * Fator 1000 pontos/USD (1 nUSD = 1 microponto), plano Free de teste e um
 * modelo novo. Sem `models` no plano, o modelo novo é o GPT do plano (#92).
 * Grava também o `config/safety`, exigido em todo envio (#104). Devolve o id do
 * modelo.
 */
export async function seedChat(
  db: Firestore,
  { plan = TEST_PLAN, model = testModel() }: { plan?: object; model?: object } = {},
): Promise<string> {
  await seedConversionRate(db, 'rate-chat', 1000);
  await seedSafetyConfig(db);
  const modelId = `model-${randomUUID()}`;
  await db.doc('plans/free').set('models' in plan ? plan : { ...plan, models: { gpt: modelId } });
  await db.doc(`models/${modelId}`).set(model);
  return modelId;
}

/** Usuário do ai-chat pronto para o chat: perfil e telefone (Free). */
export async function chatUser(
  db: Firestore,
  planId: PlanId = 'free',
): Promise<{ uid: string; auth: string }> {
  const uid = testUid();
  await db.doc(`users/${uid}`).set({ planId });
  return { uid, auth: `Bearer ${fakeIdToken({ uid, phoneNumber: '+5511999990000' })}` };
}

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';

export function chatApp(
  db: Firestore,
  {
    fetch,
    safetyFetch,
    safetyApiKey = 'sk-safety-test',
    protectedValues = [],
    now = () => new Date(),
    billingEnabled = false,
    gateway = fakeGateway(),
    imageStore = testImageStore(),
    imageModelId,
    imageTimeoutMs,
  }: {
    fetch?: typeof globalThis.fetch;
    safetyFetch?: typeof globalThis.fetch;
    safetyApiKey?: string;
    protectedValues?: readonly string[];
    now?: () => Date;
    /** `BILLING_ENABLED` (#10); o gateway é sempre um falso. */
    billingEnabled?: boolean;
    /** Stripe falsa, para conferir as chamadas (#111). */
    gateway?: FakeGateway;
    /** Imagens geradas (#126): por padrão, o emulador do Storage. */
    imageStore?: ImageStore;
    /** `models/{id}` do modelo de imagem (#126); cada teste grava o seu. */
    imageModelId?: string;
    /** Prazo da geração de imagem (#126), curto nos testes de timeout. */
    imageTimeoutMs?: number;
  } = {},
) {
  return createApp({
    db,
    verifyIdToken: fakeVerifyIdToken,
    ipHashSecret: () => 'segredo-de-teste',
    sendOobEmail: () => Promise.resolve(),
    openrouterApiKey: () => 'sk-test',
    openrouterFetch:
      fetch ?? (() => Promise.reject(new Error('A OpenRouter real nunca é chamada nos testes.'))),
    safetyApiKey: () => safetyApiKey,
    // Sem classificador simulado, a chamada falha (fechada): o real nunca é chamado.
    safetyFetch:
      safetyFetch ??
      (() => Promise.reject(new Error('O classificador real nunca é chamado nos testes.'))),
    protectedValues: () => protectedValues,
    now,
    billing: { gateway, enabled: () => billingEnabled, appBaseUrl: 'https://x' },
    imageStore,
    ...(imageModelId ? { imageModelId } : {}),
    ...(imageTimeoutMs === undefined ? {} : { imageTimeoutMs }),
  });
}

/**
 * Modelo de imagem de teste (#126): 1 nUSD por token de entrada, 2 de saída de
 * texto e 1.000 de saída de imagem. O pior caso (2.048 tokens) passa de 2 M
 * de micropontos no fator 1000, acima da franquia do `TEST_PLAN`.
 */
export function testImageModel(overrides: Record<string, unknown> = {}) {
  return testModel({
    openrouterId: 'google/gemini-3.1-flash-lite-image',
    name: 'Gemini Flash Lite Image',
    inputModalities: ['image', 'text'],
    outputModalities: ['image', 'text'],
    imageOutputNanoUsdPerMTokens: 1_000_000_000,
    ...overrides,
  });
}

/** Grava o modelo de imagem com id único e devolve o id. */
export async function seedImageModel(
  db: Firestore,
  model: object = testImageModel(),
): Promise<string> {
  const id = `image-model-${randomUUID()}`;
  await db.doc(`models/${id}`).set(model);
  return id;
}
