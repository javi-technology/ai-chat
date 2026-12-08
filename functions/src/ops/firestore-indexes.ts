// Prontidão dos índices e TTLs do Firestore depois do deploy (#48). O
// `firebase deploy --only firestore:indexes` só pede a criação; a construção é
// assíncrona, então o workflow de deploy espera aqui antes das Functions.

interface IndexField {
  fieldPath: string;
  order?: string;
  arrayConfig?: string;
}

export interface IndexConfigFile {
  indexes?: { collectionGroup: string; queryScope?: string; fields: IndexField[] }[];
  fieldOverrides?: {
    collectionGroup: string;
    fieldPath: string;
    ttl?: boolean;
    indexes?: unknown[];
  }[];
}

export interface ApiIndex {
  name?: string;
  queryScope?: string;
  fields?: IndexField[];
  state?: string;
}

export interface ApiTtlField {
  ttlConfig?: { state?: string };
}

export interface Readiness {
  ready: boolean;
  pending: string[];
  failed: string[];
}

const NEEDS_REPAIR = 'NEEDS_REPAIR';

function describeFields(fields: IndexField[]): string {
  return fields.map((f) => `${f.fieldPath} ${f.order ?? f.arrayConfig ?? ''}`.trim()).join(', ');
}

function indexKey(collectionGroup: string, queryScope: string, fields: IndexField[]): string {
  return `${collectionGroup}|${queryScope}|${describeFields(fields)}`;
}

function apiIndexKey(index: ApiIndex): string | undefined {
  const collectionGroup = /\/collectionGroups\/([^/]+)\/indexes\//.exec(index.name ?? '')?.[1];
  if (!collectionGroup) return undefined;
  // A API devolve o `__name__` implícito no fim; o firestore.indexes.json, não.
  const fields = (index.fields ?? []).filter((f) => f.fieldPath !== '__name__');
  return indexKey(collectionGroup, index.queryScope ?? 'COLLECTION', fields);
}

function ttlOverrides(config: IndexConfigFile) {
  return (config.fieldOverrides ?? []).filter((o) => o.ttl === true);
}

/** Chave `colecao.campo` dos TTLs, a mesma usada em `ttlFields`. */
export function ttlKey(override: { collectionGroup: string; fieldPath: string }): string {
  return `${override.collectionGroup}.${override.fieldPath}`;
}

export function evaluateReadiness(
  config: IndexConfigFile,
  apiIndexes: ApiIndex[],
  ttlFields: Record<string, ApiTtlField | undefined>,
): Readiness {
  const pending: string[] = [];
  const failed: string[] = [];
  const stateByKey = new Map<string, string>();
  for (const index of apiIndexes) {
    const key = apiIndexKey(index);
    if (key) stateByKey.set(key, index.state ?? 'sem estado');
  }

  for (const index of config.indexes ?? []) {
    const label = `índice ${index.collectionGroup} (${describeFields(index.fields)})`;
    const state = stateByKey.get(
      indexKey(index.collectionGroup, index.queryScope ?? 'COLLECTION', index.fields),
    );
    if (state === 'READY') continue;
    if (state === NEEDS_REPAIR) failed.push(`${label}: ${state}`);
    else pending.push(`${label}: ${state ?? 'ausente'}`);
  }

  for (const override of ttlOverrides(config)) {
    const key = ttlKey(override);
    const state = ttlFields[key]?.ttlConfig?.state;
    if (state === 'ACTIVE') continue;
    if (state === NEEDS_REPAIR) failed.push(`TTL ${key}: ${state}`);
    else pending.push(`TTL ${key}: ${state ?? 'sem estado'}`);
  }

  return { ready: pending.length === 0 && failed.length === 0, pending, failed };
}

type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string> },
) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

async function getJson<T>(fetchFn: FetchLike, url: string, accessToken: string): Promise<T> {
  const response = await fetchFn(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) {
    // Sem corpo nem cabeçalhos: só o caminho e o status.
    throw new Error(`Firestore Admin API respondeu HTTP ${String(response.status)} em ${url}`);
  }
  return (await response.json()) as T;
}

export async function fetchFirestoreIndexState(options: {
  projectId: string;
  databaseId: string;
  config: IndexConfigFile;
  accessToken: string;
  fetch: FetchLike;
}): Promise<{ indexes: ApiIndex[]; ttlFields: Record<string, ApiTtlField> }> {
  const base = `https://firestore.googleapis.com/v1/projects/${options.projectId}/databases/${options.databaseId}/collectionGroups`;
  const indexes: ApiIndex[] = [];
  let pageToken: string | undefined;
  do {
    const query = pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : '';
    const page = await getJson<{ indexes?: ApiIndex[]; nextPageToken?: string }>(
      options.fetch,
      `${base}/-/indexes${query}`,
      options.accessToken,
    );
    indexes.push(...(page.indexes ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);

  const ttlFields: Record<string, ApiTtlField> = {};
  for (const override of ttlOverrides(options.config)) {
    ttlFields[ttlKey(override)] = await getJson<ApiTtlField>(
      options.fetch,
      `${base}/${override.collectionGroup}/fields/${override.fieldPath}`,
      options.accessToken,
    );
  }
  return { indexes, ttlFields };
}

export async function waitForReadiness(options: {
  check: () => Promise<Readiness>;
  timeoutMs: number;
  intervalMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}): Promise<void> {
  const deadline = options.now() + options.timeoutMs;
  for (;;) {
    const result = await options.check();
    if (result.failed.length > 0) {
      throw new Error(`Índices do Firestore com falha: ${result.failed.join('; ')}`);
    }
    if (result.ready) {
      options.log('Índices e TTL do Firestore prontos.');
      return;
    }
    if (options.now() >= deadline) {
      throw new Error(
        `Prazo de ${String(options.timeoutMs / 1000)} s esgotado esperando o Firestore. ` +
          `Pendentes: ${result.pending.join('; ')}`,
      );
    }
    options.log(`Aguardando: ${result.pending.join('; ')}`);
    await options.sleep(options.intervalMs);
  }
}
