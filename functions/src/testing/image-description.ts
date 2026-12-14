import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { DescribeImageInput, ImageDescription } from '../chat/image-description';
import { testModel } from './chat';

/**
 * Conversão de imagem em texto simulada (#85): nenhum teste chama um modelo
 * de visão de verdade.
 */
export function describedImage(overrides: Partial<ImageDescription> = {}): ImageDescription {
  return {
    text: 'Uma placa vermelha com a palavra PARE.',
    generationId: 'gen-vision',
    servedModel: 'served/vision',
    finishReason: 'stop',
    usage: { costNanoUsd: 120, tokensIn: 1_000, tokensOut: 20, reasoningTokens: null },
    failed: false,
    aborted: false,
    ...overrides,
  };
}

/**
 * Conversor que devolve os resultados em ordem. `'throw'` lança; `'hang'`
 * espera o abort do cliente e devolve a conversão cancelada; `'generation-hang'`
 * avisa o `generationId` (primeiro chunk) e então espera o abort.
 */
export function fakeImageDescriber(
  results: readonly (ImageDescription | 'throw' | 'hang' | 'generation-hang')[] = [
    describedImage(),
  ],
) {
  const calls: Omit<DescribeImageInput, 'signal'>[] = [];
  let next = 0;
  const describe = vi.fn((input: DescribeImageInput): Promise<ImageDescription> => {
    calls.push({ model: input.model, dataUrl: input.dataUrl });
    const result = results[next] ?? describedImage();
    next += 1;
    if (result === 'throw') return Promise.reject(new Error('modelo de visão fora do ar'));
    if (result !== 'hang' && result !== 'generation-hang') return Promise.resolve(result);
    if (result === 'generation-hang') input.onGenerationId?.('gen-vision');
    return new Promise((resolve) => {
      const cancelled = () => {
        resolve(describedImage({ text: '', usage: null, finishReason: null, aborted: true }));
      };
      if (input.signal.aborted) cancelled();
      input.signal.addEventListener('abort', cancelled);
    });
  });
  return { describer: { describe }, describe, calls };
}

/** Modelo de visão da conversão: 1 nUSD por token de entrada e 2 por token de saída. */
export function visionDescriptionModel(overrides: Record<string, unknown> = {}) {
  return testModel({
    openrouterId: 'vendor/vision',
    name: 'Modelo de Visão',
    inputModalities: ['text', 'image'],
    ...overrides,
  });
}

/** `config/imageDescription` apontando para um modelo novo; devolve o id dele. */
export async function seedImageDescription(
  db: Firestore,
  model: object = visionDescriptionModel(),
): Promise<string> {
  const modelId = `vision-${randomUUID()}`;
  await db.doc(`models/${modelId}`).set(model);
  await db.doc('config/imageDescription').set({ modelId });
  return modelId;
}

export async function clearImageDescription(db: Firestore): Promise<void> {
  await db.doc('config/imageDescription').delete();
}
