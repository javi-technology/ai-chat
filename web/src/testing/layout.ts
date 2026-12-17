/** Ajudantes dos testes de layout (`*.layout.spec.ts`), só em navegador real. */
import { page } from 'vitest/browser';

/** Celular pequeno, os dois lados do corte de 360 px e desktop (#95). */
export const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 359, height: 740 },
  { width: 360, height: 740 },
  { width: 1440, height: 900 },
] as const;

export type Viewport = (typeof VIEWPORTS)[number];

export async function useViewport({ width, height }: Viewport): Promise<void> {
  await page.viewport(width, height);
  // Garante que a medida vale: sem o tamanho pedido, o teste passaria à toa.
  expect(window.innerWidth).toBe(width);
}

/** O documento e cada contêiner não têm conteúdo mais largo que eles. */
export function expectNoHorizontalOverflow(containers: Record<string, Element> = {}): void {
  for (const [name, element] of Object.entries({
    documento: document.documentElement,
    ...containers,
  })) {
    expect(element.clientWidth, `${name}: largura visível`).toBeGreaterThan(0);
    expect(element.scrollWidth, `${name}: estouro horizontal`).toBeLessThanOrEqual(
      element.clientWidth,
    );
  }
}

/**
 * Cada elemento aparece inteiro na largura da tela. Pega o corte que o
 * `scrollWidth` do documento não vê, porque o chat recorta o excesso
 * (`overflow-clip`).
 */
export function expectInsideViewport(elements: Record<string, Element>): void {
  for (const [name, element] of Object.entries(elements)) {
    const { left, right, width } = element.getBoundingClientRect();
    expect(width, `${name}: largura`).toBeGreaterThan(0);
    // Meio pixel de folga para o arredondamento de subpixel.
    expect(left, `${name}: corte à esquerda`).toBeGreaterThanOrEqual(-0.5);
    expect(right, `${name}: corte à direita`).toBeLessThanOrEqual(window.innerWidth + 0.5);
  }
}
