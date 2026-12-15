import { PANEL_GUTTER_PX, PANEL_WIDTH_PX, panelPlacement, revealScrollTop } from './panel-position';

describe('panelPlacement (corte do seletor, revisão da Lupa no #92)', () => {
  it('painel de 288 px com margem de 16 px de cada lado', () => {
    expect(PANEL_WIDTH_PX).toBe(288);
    expect(PANEL_GUTTER_PX).toBe(16);
  });

  // Botão a 73 px da esquerda (depois do botão de imagem), como no celular.
  it.each([
    // largura, esquerda do botão, deslocamento, largura do painel
    [320, 73, -57, 288],
    [360, 73, -17, 288],
    [1440, 368, 0, 288],
  ])(
    'viewport de %i px com o botão em %i: desloca %i px e tem %i px',
    (viewportWidth, anchorLeft, offset, width) => {
      const placement = panelPlacement({ viewportWidth, anchorLeft });

      expect(placement).toEqual({ offset, width });
      const left = anchorLeft + placement.offset;
      expect(left).toBeGreaterThanOrEqual(PANEL_GUTTER_PX);
      expect(left + placement.width).toBeLessThanOrEqual(viewportWidth - PANEL_GUTTER_PX);
    },
  );

  it('viewport menor que o painel mais as margens: o painel encolhe e fica nas margens', () => {
    expect(panelPlacement({ viewportWidth: 280, anchorLeft: 60 })).toEqual({
      offset: -44,
      width: 248,
    });
  });

  it('botão colado à esquerda: o painel não passa da margem esquerda', () => {
    expect(panelPlacement({ viewportWidth: 320, anchorLeft: 4 })).toEqual({
      offset: 12,
      width: 288,
    });
  });
});

describe('revealScrollTop (a lista rola sozinha, sem rolar a página)', () => {
  const view = { scrollTop: 0, viewTop: 100, viewHeight: 100 };

  it('opção já visível: não rola', () => {
    expect(revealScrollTop({ ...view, itemTop: 140, itemHeight: 44 })).toBe(0);
  });

  it('opção abaixo: rola o mínimo para mostrá-la inteira no pé', () => {
    expect(revealScrollTop({ ...view, itemTop: 220, itemHeight: 44 })).toBe(64);
  });

  it('opção acima: rola o mínimo para mostrá-la inteira no topo', () => {
    expect(revealScrollTop({ ...view, scrollTop: 80, itemTop: 60, itemHeight: 44 })).toBe(40);
  });
});
