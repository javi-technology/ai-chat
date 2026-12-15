import { attachmentDataUrlOf, availableMicropoints, toConversation, toMessage } from './chat-data';

describe('toConversation', () => {
  it('lê id, título e data de atualização', () => {
    const updatedAt = { toDate: () => new Date('2026-12-03T12:00:00Z') };
    expect(toConversation('c1', { uid: 'ana', title: 'Receitas', updatedAt })).toEqual({
      id: 'c1',
      title: 'Receitas',
      updatedAt: new Date('2026-12-03T12:00:00Z'),
    });
  });

  it('sem título vira "Sem título"', () => {
    expect(toConversation('c1', {}).title).toBe('Sem título');
  });
});

describe('toMessage', () => {
  it('lê papel, conteúdo e status', () => {
    expect(
      toMessage('m1', { role: 'assistant', content: 'Oi', status: 'interrupted', position: 1 }),
    ).toEqual({ id: 'm1', role: 'assistant', content: 'Oi', status: 'interrupted' });
  });

  it('descarta documento fora do formato', () => {
    expect(toMessage('m1', { role: 'system', content: 'x' })).toBeNull();
    expect(toMessage('m1', { role: 'user' })).toBeNull();
  });
  it('lê as referências das imagens anexadas, descartando as fora do formato (#83)', () => {
    expect(
      toMessage('m1', {
        role: 'user',
        content: '',
        status: 'complete',
        attachments: [
          { id: 'a1', mimeType: 'image/jpeg', width: 800, height: 600 },
          { id: 'a2' },
          'lixo',
        ],
      }),
    ).toEqual({
      id: 'm1',
      role: 'user',
      content: '',
      status: 'complete',
      attachments: [{ id: 'a1', width: 800, height: 600 }],
    });
  });
});

describe('attachmentDataUrlOf', () => {
  it('anexo legado com a descrição da #85 abre igual: o campo é ignorado (#92)', () => {
    const dataUrl = 'data:image/png;base64,AAAA';
    expect(attachmentDataUrlOf({ dataUrl, description: 'Um gato preto', messageId: 'm1' })).toBe(
      dataUrl,
    );
    expect(
      toMessage('m1', {
        role: 'user',
        content: 'Veja',
        attachments: [{ id: 'a1', mimeType: 'image/png', width: 10, height: 20, description: 'x' }],
      })?.attachments,
    ).toEqual([{ id: 'a1', width: 10, height: 20 }]);
  });

  it('devolve o data URL de imagem do anexo; fora do formato ou ausente, null', () => {
    expect(attachmentDataUrlOf({ dataUrl: 'data:image/jpeg;base64,/9j/' })).toBe(
      'data:image/jpeg;base64,/9j/',
    );
    expect(attachmentDataUrlOf({ dataUrl: 'javascript:alert(1)' })).toBeNull();
    expect(attachmentDataUrlOf({ dataUrl: 1 })).toBeNull();
    expect(attachmentDataUrlOf(undefined)).toBeNull();
  });

  it('só aceita PNG, JPEG ou WebP em base64 (nunca SVG)', () => {
    expect(attachmentDataUrlOf({ dataUrl: 'data:image/png;base64,iVBO' })).toBe(
      'data:image/png;base64,iVBO',
    );
    expect(attachmentDataUrlOf({ dataUrl: 'data:image/webp;base64,UklG' })).toBe(
      'data:image/webp;base64,UklG',
    );
    expect(attachmentDataUrlOf({ dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' })).toBeNull();
    expect(attachmentDataUrlOf({ dataUrl: 'data:image/svg+xml,<svg onload=x>' })).toBeNull();
    expect(attachmentDataUrlOf({ dataUrl: 'data:image/png,cru' })).toBeNull();
  });
});

describe('availableMicropoints', () => {
  it('é franquia + recarga - reservado', () => {
    expect(
      availableMicropoints({
        franchiseMicropoints: 1_000_000,
        topupMicropoints: 500_000,
        heldMicropoints: 200_000,
      }),
    ).toBe(1_300_000);
  });

  it('soma o saldo da cota diária do Free do assinante que zerou', () => {
    expect(
      availableMicropoints({
        franchiseMicropoints: 0,
        topupMicropoints: 0,
        heldMicropoints: 150,
        freeQuotaMicropoints: 30_000_000,
      }),
    ).toBe(30_000_000 - 150);
  });

  it('carteira ausente ou com campo inválido é sem dado (null), nunca zero', () => {
    expect(availableMicropoints(undefined)).toBeNull();
    expect(availableMicropoints({ franchiseMicropoints: 'x' })).toBeNull();
  });
});
