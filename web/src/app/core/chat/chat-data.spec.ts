import { availableMicropoints, toConversation, toMessage } from './chat-data';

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
