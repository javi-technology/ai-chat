/** Ajudantes dos testes de layout (`*.layout.spec.ts`), só em navegador real. */
// Só os tipos: declara o `send` da sessão CDP.
import type {} from '@vitest/browser-playwright';
import { cdp, page } from 'vitest/browser';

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

/**
 * Alvo de toque de um botão estendido por `::before` absoluto, em medida exata
 * (o `elementFromPoint` arredonda e mediria até 1 px a mais). O `::before` se
 * ancora por dentro da borda do botão. Confere que os cantos recebem o toque.
 */
export function touchTarget(button: HTMLElement): DOMRect {
  const box = button.getBoundingClientRect();
  const before = getComputedStyle(button, '::before');
  const target = new DOMRect(
    box.left + button.clientLeft + parseFloat(before.left),
    box.top + button.clientTop + parseFloat(before.top),
    parseFloat(before.width),
    parseFloat(before.height),
  );
  for (const x of [target.left + 1, target.right - 1]) {
    for (const y of [target.top + 1, target.bottom - 1]) {
      const hit = document.elementFromPoint(x, y);
      expect(button.contains(hit), `toque em ${String(x)}, ${String(y)}`).toBe(true);
    }
  }
  return target;
}

export const THEMES = ['light', 'dark'] as const;

/** Simula o tema do sistema (`prefers-color-scheme`) no Chromium. */
export async function useTheme(theme: (typeof THEMES)[number]): Promise<void> {
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: theme }],
  });
  // Sem isso, uma simulação que não pegou testaria o tema claro duas vezes.
  expect(window.matchMedia('(prefers-color-scheme: dark)').matches).toBe(theme === 'dark');
}

/** Letras de um título longo que precisam aparecer antes das reticências. */
const MIN_TITLE_CHARS = 8;

/**
 * Título legível: inteiro ou, se longo e truncado, com pelo menos
 * `MIN_TITLE_CHARS` letras à vista; opaco e com contraste AA (4,5:1).
 */
export function expectReadableTitle(title: HTMLElement): void {
  const chars = visibleChars(title);
  const total = title.textContent.trim().length;
  expect(chars, 'letras visíveis do título').toBeGreaterThanOrEqual(
    total <= 2 * MIN_TITLE_CHARS ? total : MIN_TITLE_CHARS,
  );
  expectInsideViewport({ título: title });

  let background: Element | null = title;
  for (let node: Element | null = title; node; node = node.parentElement) {
    expect(getComputedStyle(node).opacity, 'opacidade').toBe('1');
  }
  while (background && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)') {
    background = background.parentElement;
  }
  const contrast = contrastRatio(
    getComputedStyle(title).color,
    getComputedStyle(background ?? document.body).backgroundColor,
  );
  expect(contrast, 'contraste do título').toBeGreaterThanOrEqual(4.5);
}

/** Letras que cabem inteiras no elemento, já descontadas as reticências. */
function visibleChars(element: HTMLElement): number {
  const text = element.firstChild;
  if (!(text instanceof Text)) throw new Error('o título deveria ter só texto');
  const truncated = element.scrollWidth > element.clientWidth;
  const ellipsis = truncated ? textWidth('…', element) : 0;
  const limit = element.getBoundingClientRect().right - ellipsis + 0.5;
  const range = document.createRange();
  const start = text.data.length - text.data.trimStart().length;
  let count = 0;
  for (let i = start; i < text.data.trimEnd().length; i += 1) {
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    if (range.getBoundingClientRect().right > limit) break;
    count += 1;
  }
  return count;
}

function textWidth(text: string, like: Element): number {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) throw new Error('canvas 2d indisponível');
  context.font = getComputedStyle(like).font;
  return context.measureText(text).width;
}

/** Razão de contraste da WCAG entre duas cores `rgb(r, g, b)`. */
export function contrastRatio(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function luminance(color: string): number {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (!match) throw new Error(`cor fora do formato esperado: ${color}`);
  const [r = 0, g = 0, b = 0] = match.slice(1).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
