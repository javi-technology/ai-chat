import {
  attachmentDataUrlOf,
  availableMicropoints,
  nextExpirationOf,
  toConversation,
  toMessage,
} from './chat-data';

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

describe('toMessage: outro modelo respondeu (#131)', () => {
  const base = { role: 'assistant', content: 'Oi', status: 'complete' };

  it('lê as marcas do modelo pedido e do que respondeu', () => {
    const fallback = { requested: 'gpt', served: 'claude' };
    expect(toMessage('m1', { ...base, fallback })?.fallback).toEqual(fallback);
  });

  it('fora do formato ou ausente, a mensagem aparece sem o aviso', () => {
    expect(toMessage('m1', base)).not.toHaveProperty('fallback');
    expect(toMessage('m1', { ...base, fallback: { requested: 'gpt', served: 'outra' } })).toEqual({
      id: 'm1',
      ...base,
    });
  });
});

describe('toMessage: imagem gerada (#126)', () => {
  it('marca o anexo da resposta com source "generated" como imagem gerada', () => {
    expect(
      toMessage('m2', {
        role: 'assistant',
        content: '',
        status: 'complete',
        attachments: [
          { id: 'g1', mimeType: 'image/png', width: 1024, height: 1024, source: 'generated' },
          { id: 'a1', mimeType: 'image/png', width: 10, height: 20, source: 'outro' },
        ],
      })?.attachments,
    ).toEqual([
      { id: 'g1', width: 1024, height: 1024, generated: true },
      { id: 'a1', width: 10, height: 20 },
    ]);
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

  it('pacote vencido ainda sem baixa não conta, salvo a parte coberta pelo reservado (#91)', () => {
    const NOW = Date.parse('2026-12-14T15:00:00Z');
    const timestamp = (iso: string) => ({ toDate: () => new Date(iso) });
    const wallet = {
      franchiseMicropoints: 6_000,
      topupMicropoints: 0,
      heldMicropoints: 400,
      franchiseLots: [
        {
          id: 'p1',
          kind: 'monthly',
          micropoints: 5_000,
          expiresAt: timestamp('2027-01-14T15:00:00Z'),
          writeOffs: 0,
        },
        {
          id: 'p2',
          kind: 'monthly',
          micropoints: 1_000,
          expiresAt: timestamp('2026-12-13T15:00:00Z'),
          writeOffs: 0,
        },
      ],
    };

    // Igual ao summarizeBalance do GET /catalog: 6.000 − 400 − (1.000 − 400).
    expect(availableMicropoints(wallet, NOW)).toBe(5_000);
  });

  it('carteira ausente ou com campo inválido é sem dado (null), nunca zero', () => {
    expect(availableMicropoints(undefined)).toBeNull();
    expect(availableMicropoints({ franchiseMicropoints: 'x' })).toBeNull();
  });
});

describe('nextExpirationOf (#91)', () => {
  const NOW = Date.parse('2026-12-14T15:00:00Z');
  const timestamp = (iso: string) => ({ toDate: () => new Date(iso) });

  it('pacote mensal vigente que vence antes, com pontos e data', () => {
    expect(
      nextExpirationOf(
        {
          franchiseMicropoints: 8_000,
          topupMicropoints: 0,
          heldMicropoints: 0,
          franchiseLots: [
            {
              id: 'p3',
              kind: 'monthly',
              micropoints: 5_000,
              expiresAt: timestamp('2027-04-05T15:00:00Z'),
              writeOffs: 0,
            },
            {
              id: 'p4',
              kind: 'monthly',
              micropoints: 3_000,
              expiresAt: timestamp('2027-03-05T15:00:00Z'),
              writeOffs: 0,
            },
          ],
        },
        NOW,
      ),
    ).toEqual({ micropoints: 3_000, expiresAt: new Date('2027-03-05T15:00:00Z') });
  });

  it('null sem carteira, sem pacotes, só com a franquia do dia ou com pacote fora do formato', () => {
    expect(nextExpirationOf(undefined, NOW)).toBeNull();
    expect(
      nextExpirationOf({ franchiseMicropoints: 30, topupMicropoints: 0, heldMicropoints: 0 }, NOW),
    ).toBeNull();
    expect(
      nextExpirationOf(
        {
          franchiseMicropoints: 30,
          topupMicropoints: 0,
          heldMicropoints: 0,
          franchiseLots: [
            { kind: 'daily', micropoints: 30, expiresAt: timestamp('2026-12-15T03:00:00Z') },
            { kind: 'monthly', micropoints: 'x', expiresAt: timestamp('2027-03-05T15:00:00Z') },
            'lixo',
          ],
        },
        NOW,
      ),
    ).toBeNull();
  });
});

describe('carteira fora do formato na web (#91, falha fechado)', () => {
  const NOW = Date.parse('2026-12-14T15:00:00Z');
  const timestamp = (iso: string) => ({ toDate: () => new Date(iso) });
  const LOT = {
    id: '2026-12',
    kind: 'monthly',
    micropoints: 1_000,
    expiresAt: timestamp('2027-03-14T15:00:00Z'),
    writeOffs: 0,
  };
  const wallet = (lot: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    franchiseMicropoints: 1_000,
    topupMicropoints: 0,
    heldMicropoints: 0,
    franchiseLots: [lot],
    ...extra,
  });

  it.each<[string, Record<string, unknown>]>([
    ['pacote mensal com expiresAt null (Lupa 1)', wallet({ ...LOT, expiresAt: null })],
    ['pacote com micropoints 1.5 (Lupa 2)', wallet({ ...LOT, micropoints: 1.5 })],
    ['pacote com writeOffs em texto (Lupa 3)', wallet({ ...LOT, writeOffs: 'texto' })],
    ['pacote com id vazio', wallet({ ...LOT, id: '' })],
    ['pacote descartável (lixo) na lista', { ...wallet(LOT), franchiseLots: [LOT, 'lixo'] }],
    ['reservado fracionário', wallet(LOT, { heldMicropoints: 0.5 })],
    ['cota do Free em texto', wallet(LOT, { freeQuotaMicropoints: '30' })],
    ['franquia diferente da soma dos pacotes', wallet(LOT, { franchiseMicropoints: 9_000 })],
  ])('%s: saldo e próxima expiração são sem dado (null)', (_name, data) => {
    expect(availableMicropoints(data, NOW)).toBeNull();
    expect(nextExpirationOf(data, NOW)).toBeNull();
  });
});

describe('toMessage: cartão de desambiguação (#152)', () => {
  const card = {
    role: 'user',
    kind: 'image_intent',
    content: 'foto de um gato',
    status: 'complete',
  };

  it('o pendente aparece como pergunta, com o prompt e a imagem guardada', () => {
    expect(
      toMessage('i1', {
        ...card,
        intent: 'pending',
        attachments: [{ id: 'a1', mimeType: 'image/png', width: 10, height: 10 }],
      }),
    ).toEqual({
      id: 'i1',
      role: 'user',
      content: 'foto de um gato',
      status: 'complete',
      intent: 'pending',
      attachments: [{ id: 'a1', width: 10, height: 10 }],
    });
  });

  it('escolhido, descartado ou fora do formato, some da conversa', () => {
    for (const intent of ['image', 'text', 'dismissed', 'outro', undefined]) {
      expect(toMessage('i1', { ...card, intent })).toBeNull();
    }
  });
});
