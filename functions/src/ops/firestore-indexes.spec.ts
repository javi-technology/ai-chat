import {
  evaluateReadiness,
  fetchFirestoreIndexState,
  waitForReadiness,
  type IndexConfigFile,
  type Readiness,
} from './firestore-indexes';

const CONFIG: IndexConfigFile = {
  indexes: [
    {
      collectionGroup: 'reservations',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'expiresAt', order: 'ASCENDING' },
      ],
    },
    {
      collectionGroup: 'conversations',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'uid', order: 'ASCENDING' },
        { fieldPath: 'updatedAt', order: 'DESCENDING' },
      ],
    },
  ],
  fieldOverrides: [
    { collectionGroup: 'rateLimits', fieldPath: 'expiresAt', ttl: true, indexes: [] },
    { collectionGroup: 'legacy', fieldPath: 'x', indexes: [] },
  ],
};

const DB = 'projects/aichat-a7bbe/databases/(default)';

function apiIndex(collectionGroup: string, fields: [string, string][], state: string) {
  return {
    name: `${DB}/collectionGroups/${collectionGroup}/indexes/id-${collectionGroup}`,
    queryScope: 'COLLECTION',
    // A API acrescenta `__name__` no fim dos índices compostos.
    fields: [
      ...fields.map(([fieldPath, order]) => ({ fieldPath, order })),
      { fieldPath: '__name__', order: fields.at(-1)?.[1] ?? 'ASCENDING' },
    ],
    state,
  };
}

const RESERVATIONS: [string, string][] = [
  ['status', 'ASCENDING'],
  ['expiresAt', 'ASCENDING'],
];
const CONVERSATIONS: [string, string][] = [
  ['uid', 'ASCENDING'],
  ['updatedAt', 'DESCENDING'],
];

describe('evaluateReadiness', () => {
  it('fica pronto com todos os índices READY e o TTL ACTIVE', () => {
    const result = evaluateReadiness(
      CONFIG,
      [
        apiIndex('reservations', RESERVATIONS, 'READY'),
        apiIndex('conversations', CONVERSATIONS, 'READY'),
      ],
      { 'rateLimits.expiresAt': { ttlConfig: { state: 'ACTIVE' } } },
    );

    expect(result).toEqual({ ready: true, pending: [], failed: [] });
  });

  it('lista como pendente o índice em construção, o ausente e o TTL sem estado', () => {
    const result = evaluateReadiness(CONFIG, [apiIndex('reservations', RESERVATIONS, 'CREATING')], {
      'rateLimits.expiresAt': {},
    });

    expect(result.ready).toBe(false);
    expect(result.failed).toEqual([]);
    expect(result.pending).toEqual([
      'índice reservations (status ASCENDING, expiresAt ASCENDING): CREATING',
      'índice conversations (uid ASCENDING, updatedAt DESCENDING): ausente',
      'TTL rateLimits.expiresAt: sem estado',
    ]);
  });

  it('não confunde índices com a mesma coleção e ordem diferente', () => {
    const result = evaluateReadiness(
      { indexes: [CONFIG.indexes?.[1] ?? { collectionGroup: '', fields: [] }] },
      [
        apiIndex(
          'conversations',
          [
            ['uid', 'ASCENDING'],
            ['updatedAt', 'ASCENDING'],
          ],
          'READY',
        ),
      ],
      {},
    );

    expect(result.pending).toEqual([
      'índice conversations (uid ASCENDING, updatedAt DESCENDING): ausente',
    ]);
  });

  it('marca como falha o índice ou o TTL em NEEDS_REPAIR', () => {
    const result = evaluateReadiness(
      CONFIG,
      [
        apiIndex('reservations', RESERVATIONS, 'NEEDS_REPAIR'),
        apiIndex('conversations', CONVERSATIONS, 'READY'),
      ],
      { 'rateLimits.expiresAt': { ttlConfig: { state: 'NEEDS_REPAIR' } } },
    );

    expect(result.ready).toBe(false);
    expect(result.failed).toEqual([
      'índice reservations (status ASCENDING, expiresAt ASCENDING): NEEDS_REPAIR',
      'TTL rateLimits.expiresAt: NEEDS_REPAIR',
    ]);
  });
});

describe('fetchFirestoreIndexState', () => {
  it('pagina a lista de índices e lê o TTL de cada override, com o token só no cabeçalho', async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const fakeFetch = (input: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: input, auth: init?.headers?.['Authorization'] ?? null });
      const url = new URL(input);
      let body: unknown;
      if (url.pathname.endsWith('/collectionGroups/-/indexes')) {
        body = url.searchParams.get('pageToken')
          ? { indexes: [apiIndex('conversations', CONVERSATIONS, 'READY')] }
          : { indexes: [apiIndex('reservations', RESERVATIONS, 'READY')], nextPageToken: 'p2' };
      } else {
        body = { ttlConfig: { state: 'ACTIVE' } };
      }
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    };

    const state = await fetchFirestoreIndexState({
      projectId: 'aichat-a7bbe',
      databaseId: '(default)',
      config: CONFIG,
      accessToken: 'tok',
      fetch: fakeFetch,
    });

    expect(state.indexes).toHaveLength(2);
    expect(state.ttlFields).toEqual({ 'rateLimits.expiresAt': { ttlConfig: { state: 'ACTIVE' } } });
    expect(calls.map((c) => c.url)).toEqual([
      'https://firestore.googleapis.com/v1/projects/aichat-a7bbe/databases/(default)/collectionGroups/-/indexes',
      'https://firestore.googleapis.com/v1/projects/aichat-a7bbe/databases/(default)/collectionGroups/-/indexes?pageToken=p2',
      'https://firestore.googleapis.com/v1/projects/aichat-a7bbe/databases/(default)/collectionGroups/rateLimits/fields/expiresAt',
    ]);
    expect(calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  it('falha com o status HTTP, sem repetir o token na mensagem', async () => {
    const fakeFetch = () => Promise.resolve(new Response('{"error":"denied"}', { status: 403 }));

    const attempt = fetchFirestoreIndexState({
      projectId: 'aichat-a7bbe',
      databaseId: '(default)',
      config: CONFIG,
      accessToken: 'segredo-do-token',
      fetch: fakeFetch,
    });

    await expect(attempt).rejects.toThrow(/HTTP 403/);
    await expect(attempt).rejects.not.toThrow(/segredo-do-token/);
  });
});

describe('waitForReadiness', () => {
  function clock() {
    let current = 0;
    return {
      now: () => current,
      sleep: (ms: number) => {
        current += ms;
        return Promise.resolve();
      },
    };
  }
  const pending: Readiness = { ready: false, pending: ['índice x: CREATING'], failed: [] };
  const ready: Readiness = { ready: true, pending: [], failed: [] };

  it('consulta de novo no intervalo até tudo ficar pronto', async () => {
    const results = [pending, pending, ready];
    const check = vi.fn(() => Promise.resolve(results.shift() ?? ready));
    const logs: string[] = [];

    await waitForReadiness({
      check,
      timeoutMs: 60_000,
      intervalMs: 10_000,
      ...clock(),
      log: (line) => logs.push(line),
    });

    expect(check).toHaveBeenCalledTimes(3);
    expect(logs.at(-1)).toBe('Índices e TTL do Firestore prontos.');
  });

  it('falha ao estourar o prazo, listando o que ficou pendente', async () => {
    const check = vi.fn(() => Promise.resolve(pending));

    await expect(
      waitForReadiness({
        check,
        timeoutMs: 30_000,
        intervalMs: 10_000,
        ...clock(),
        log: () => undefined,
      }),
    ).rejects.toThrow(
      'Prazo de 30 s esgotado esperando o Firestore. Pendentes: índice x: CREATING',
    );
    expect(check).toHaveBeenCalledTimes(4);
  });

  it('falha na hora quando algum índice precisa de reparo', async () => {
    const check = vi.fn(() =>
      Promise.resolve<Readiness>({ ready: false, pending: [], failed: ['índice y: NEEDS_REPAIR'] }),
    );

    await expect(
      waitForReadiness({
        check,
        timeoutMs: 30_000,
        intervalMs: 10_000,
        ...clock(),
        log: () => undefined,
      }),
    ).rejects.toThrow('Índices do Firestore com falha: índice y: NEEDS_REPAIR');
    expect(check).toHaveBeenCalledTimes(1);
  });
});
