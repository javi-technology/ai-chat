/** Largura do painel do seletor quando cabe na tela (w-72). */
export const PANEL_WIDTH_PX = 288;
/** Margem mínima entre o painel e as bordas da tela (1rem). */
export const PANEL_GUTTER_PX = 16;

/**
 * Posição do painel (#92, revisão da Lupa): ancorado na esquerda do botão
 * quando cabe; senão, empurrado para a esquerda até caber, sem passar da
 * margem esquerda. Em tela menor que o painel mais as margens, encolhe.
 * `offset` é relativo à esquerda do botão.
 */
export function panelPlacement({
  viewportWidth,
  anchorLeft,
}: {
  viewportWidth: number;
  anchorLeft: number;
}): { offset: number; width: number } {
  const width = Math.max(0, Math.min(PANEL_WIDTH_PX, viewportWidth - 2 * PANEL_GUTTER_PX));
  const maxLeft = viewportWidth - PANEL_GUTTER_PX - width;
  const left = Math.max(PANEL_GUTTER_PX, Math.min(anchorLeft, maxLeft));
  return { offset: left - anchorLeft, width };
}

/**
 * `scrollTop` da lista que mostra a opção inteira, rolando o mínimo. Só a
 * lista rola: o `scrollIntoView` rolaria também os contêineres da página,
 * inclusive na horizontal. `viewTop` e `itemTop` vêm do retângulo na tela.
 */
export function revealScrollTop({
  scrollTop,
  viewTop,
  viewHeight,
  itemTop,
  itemHeight,
}: {
  scrollTop: number;
  viewTop: number;
  viewHeight: number;
  itemTop: number;
  itemHeight: number;
}): number {
  const top = itemTop - viewTop + scrollTop;
  if (top < scrollTop) return top;
  if (top + itemHeight > scrollTop + viewHeight) return top + itemHeight - viewHeight;
  return scrollTop;
}
