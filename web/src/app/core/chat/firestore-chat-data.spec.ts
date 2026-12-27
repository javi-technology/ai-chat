import { firstValueFrom, take, toArray } from 'rxjs';
import { FirestoreChatData, type FirestoreReads } from './firestore-chat-data';

function fakeReads() {
  const reads = {
    watchQuery: vi.fn<FirestoreReads['watchQuery']>(() => () => undefined),
    watchDoc: vi.fn<FirestoreReads['watchDoc']>(() => () => undefined),
  };
  return reads;
}

describe('FirestoreChatData', () => {
  it('lista as conversas do usuário, da mais recente para a mais antiga', async () => {
    const reads = fakeReads();
    reads.watchQuery.mockImplementation((_query, next) => {
      next([{ id: 'c1', data: { title: 'Receitas' } }]);
      return () => undefined;
    });

    const list = await firstValueFrom(new FirestoreChatData(reads).conversations('ana'));

    expect(list).toEqual([{ id: 'c1', title: 'Receitas', updatedAt: null }]);
    expect(reads.watchQuery.mock.calls[0]?.[0]).toEqual({
      path: 'conversations',
      whereUid: 'ana',
      orderBy: 'updatedAt',
      direction: 'desc',
    });
  });

  it('lê as mensagens em ordem de posição, sem as fora do formato', async () => {
    const reads = fakeReads();
    reads.watchQuery.mockImplementation((_query, next) => {
      next([
        { id: 'm1', data: { role: 'user', content: 'Oi', status: 'complete' } },
        { id: 'm2', data: { role: 'system', content: 'x' } },
      ]);
      return () => undefined;
    });

    const list = await firstValueFrom(new FirestoreChatData(reads).messages('c1'));

    expect(list.map((m) => m.id)).toEqual(['m1']);
    expect(reads.watchQuery.mock.calls[0]?.[0]).toEqual({
      path: 'conversations/c1/messages',
      orderBy: 'position',
      direction: 'asc',
    });
  });

  it('anexo: lê o data URL da imagem em conversations/{id}/attachments/{id} (#83)', async () => {
    const reads = fakeReads();
    reads.watchDoc.mockImplementation((path, next) => {
      expect(path).toBe('conversations/c1/attachments/a1');
      next({ dataUrl: 'data:image/png;base64,iVBO' });
      return () => undefined;
    });

    const url = await firstValueFrom(new FirestoreChatData(reads).attachment('c1', 'a1'));

    expect(url).toBe('data:image/png;base64,iVBO');
  });

  it('saldo: carteira ausente é null e a atualização chega em tempo real', async () => {
    const reads = fakeReads();
    reads.watchDoc.mockImplementation((path, next) => {
      expect(path).toBe('wallets/ana');
      next(undefined);
      next({ franchiseMicropoints: 2_000_000, topupMicropoints: 0, heldMicropoints: 0 });
      return () => undefined;
    });

    const values = await firstValueFrom(
      new FirestoreChatData(reads).balance('ana').pipe(take(2), toArray()),
    );

    expect(values).toEqual([null, 2_000_000]);
  });

  it('próxima expiração (#91): lê os pacotes da carteira em tempo real', async () => {
    const reads = fakeReads();
    reads.watchDoc.mockImplementation((path, next) => {
      expect(path).toBe('wallets/ana');
      next(undefined);
      next({
        franchiseMicropoints: 1_000,
        topupMicropoints: 0,
        heldMicropoints: 0,
        franchiseLots: [
          {
            id: 'p1',
            kind: 'monthly',
            micropoints: 1_000,
            expiresAt: { toDate: () => new Date('2999-03-05T15:00:00Z') },
            writeOffs: 0,
          },
        ],
      });
      return () => undefined;
    });

    const values = await firstValueFrom(
      new FirestoreChatData(reads).nextExpiration('ana').pipe(take(2), toArray()),
    );

    expect(values).toEqual([
      null,
      { micropoints: 1_000, expiresAt: new Date('2999-03-05T15:00:00Z') },
    ]);
  });

  it('saldo (#91): desconta pacote vencido sem baixa pelo relógio atual, como o GET /catalog', async () => {
    const reads = fakeReads();
    reads.watchDoc.mockImplementation((_path, next) => {
      next({
        franchiseMicropoints: 3_000,
        topupMicropoints: 0,
        heldMicropoints: 0,
        franchiseLots: [
          {
            id: 'p2',
            kind: 'monthly',
            micropoints: 2_000,
            expiresAt: { toDate: () => new Date('2999-01-01') },
            writeOffs: 0,
          },
          {
            id: 'p3',
            kind: 'monthly',
            micropoints: 1_000,
            expiresAt: { toDate: () => new Date('2000-01-01') },
            writeOffs: 0,
          },
        ],
      });
      return () => undefined;
    });

    expect(await firstValueFrom(new FirestoreChatData(reads).balance('ana'))).toBe(2_000);
  });

  it('saldo pago (#132): sem a franquia do dia, em tempo real', async () => {
    const reads = fakeReads();
    reads.watchDoc.mockImplementation((path, next) => {
      expect(path).toBe('wallets/ana');
      next(undefined);
      next({
        franchiseMicropoints: 1_000,
        topupMicropoints: 700,
        heldMicropoints: 0,
        franchiseLots: [
          {
            id: 'hoje',
            kind: 'daily',
            micropoints: 1_000,
            expiresAt: { toDate: () => new Date('2099-01-01') },
            writeOffs: 0,
          },
        ],
      });
      return () => undefined;
    });

    const values = await firstValueFrom(
      new FirestoreChatData(reads).paidBalance('ana').pipe(take(2), toArray()),
    );

    expect(values).toEqual([null, 700]);
  });

  it('saldo, expiração e cota do Free dividem uma única leitura da carteira', () => {
    const reads = fakeReads();
    const data = new FirestoreChatData(reads);

    const subscriptions = [
      data.balance('ana').subscribe(),
      data.paidBalance('ana').subscribe(),
      data.nextExpiration('ana').subscribe(),
      data.freeQuotaDay('ana').subscribe(),
    ];

    expect(reads.watchDoc).toHaveBeenCalledTimes(1);
    subscriptions.forEach((s) => {
      s.unsubscribe();
    });
  });

  it('cota do Free: lê o dia da marca na carteira, null sem marca ou sem carteira', async () => {
    const reads = fakeReads();
    reads.watchDoc.mockImplementation((path, next) => {
      expect(path).toBe('wallets/ana');
      next(undefined);
      next({ franchiseMicropoints: 0, topupMicropoints: 0, heldMicropoints: 0 });
      next({ franchiseMicropoints: 1, freeQuotaPeriodId: '2026-12-03' });
      return () => undefined;
    });

    const values = await firstValueFrom(
      new FirestoreChatData(reads).freeQuotaDay('ana').pipe(take(3), toArray()),
    );

    expect(values).toEqual([null, null, '2026-12-03']);
  });

  it('repassa a falha de leitura como erro e cancela o listener ao sair', async () => {
    const reads = fakeReads();
    const unsubscribe = vi.fn();
    reads.watchQuery.mockImplementation((_query, _next, error) => {
      error(new Error('permission-denied'));
      return unsubscribe;
    });

    await expect(firstValueFrom(new FirestoreChatData(reads).conversations('ana'))).rejects.toThrow(
      'permission-denied',
    );
    expect(unsubscribe).toHaveBeenCalled();
  });
});
