import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { estimateContextTokens, type PlanId } from '@ai-chat/shared';
import { createApp } from '../app';
import type { ImageDescriber } from '../chat/image-description';
import { GENERATOR_POLICY } from '../safety/policy';
import { fakeIdToken, fakeVerifyIdToken } from './auth';
import { seedConversionRate, testUid } from './firestore';

/** Plano de teste: valores só para as contas dos testes, não os de produção. */
export const TEST_PLAN = {
  maxTokens: 100,
  contextTokens: 1000,
  allowanceNanoUsd: 1_000_000,
  tiers: ['basic'],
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
 * modelo novo. Devolve o id do modelo.
 */
export async function seedChat(
  db: Firestore,
  { plan = TEST_PLAN, model = testModel() }: { plan?: object; model?: object } = {},
): Promise<string> {
  await seedConversionRate(db, 'rate-chat', 1000);
  await db.doc('plans/free').set(plan);
  const modelId = `model-${randomUUID()}`;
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
    imageDescriber,
    now = () => new Date(),
  }: {
    fetch?: typeof globalThis.fetch;
    safetyFetch?: typeof globalThis.fetch;
    safetyApiKey?: string;
    protectedValues?: readonly string[];
    imageDescriber?: ImageDescriber;
    now?: () => Date;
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
    // Sem conversor simulado, a conversão falha (fechada): o real nunca é chamado.
    imageDescriber: imageDescriber ?? {
      describe: () =>
        Promise.reject(new Error('O modelo de visão real nunca é chamado nos testes.')),
    },
    now,
  });
}
