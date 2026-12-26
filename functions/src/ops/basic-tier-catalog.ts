import type {
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Query,
  Transaction,
} from 'firebase-admin/firestore';
import type { z } from 'zod';
import type { Tier } from '../../../shared/src/catalog-keys.ts';
import { modelSchema, planSchema } from '../catalog/schemas.ts';

type Fields = Record<string, unknown>;

const GEMINI_ID = 'gemini-3-1-flash-lite';
const LUNA_ID = 'gpt-6-luna';
const MINI_ID = 'gpt-4-1-mini';
const GEMINI_PATH = `models/${GEMINI_ID}`;
const LUNA_PATH = `models/${LUNA_ID}`;
const PLUS_PATH = 'plans/plus';

/**
 * Faixa do GPT-6 Luna: ponto único, usado também pelo seed do emulador. Custa
 * 350 µUSD por mensagem típica, abaixo do teto de 1.000 da básica (bloco 3).
 */
export const LUNA_TIER: Tier = 'basic';

/** Campos editoriais do Luna: a `sincronizarModelos` nunca os muda. */
const LUNA_EDITORIAL: Fields & { openrouterId: string } = {
  openrouterId: 'openai/gpt-6-luna',
  name: 'GPT-6 Luna',
  tier: LUNA_TIER,
};

/**
 * Campos do Luna que a `sincronizarModelos` mantém, conferidos em
 * GET /api/v1/models: só são gravados na criação do documento.
 */
const LUNA_SYNCED: Fields = {
  contextTokens: 1_050_000,
  promptNanoUsdPerMTokens: 100_000_000,
  completionNanoUsdPerMTokens: 500_000_000,
  inputModalities: ['file', 'image', 'text'],
};

/** Documentos que a troca lê; `undefined` quando não existem. */
export interface CatalogState {
  gemini: Fields | undefined;
  luna: Fields | undefined;
  plus: Fields | undefined;
  /** Ids de `models` que já apontam para o slug do Luna. */
  lunaIds: string[];
}

export interface CatalogChange {
  path: string;
  kind: 'create' | 'update';
  /** Valores atuais dos campos alterados (sem os ausentes). */
  from: Fields;
  /** Campos a gravar (caminho pontuado no plano). */
  fields: Fields;
}

/**
 * Mudanças da #146: o Gemini 3.1 Flash Lite passa para a faixa `basic` (reserva
 * no Free, #131) e o GPT-6 Luna entra no Plus no lugar do GPT-4.1 Mini, que a
 * OpenRouter desativa em 14/01/2027. Lança se o estado não for o anterior nem o
 * posterior à troca, ou se algum documento, no estado final, não puder ser lido
 * pelo schema do catálogo; já aplicada, devolve lista vazia.
 */
export function catalogChanges({ gemini, luna, plus, lunaIds }: CatalogState): CatalogChange[] {
  const geminiUpdate = geminiChange(gemini);
  const lunaUpdate = lunaChange(luna, lunaIds);
  const plusUpdate = plusChange(plus, luna);
  // Também sem mudança: um documento ilegível não pode passar por "já atualizado".
  requireReadable(GEMINI_PATH, modelSchema, finalState(gemini, geminiUpdate));
  requireReadable(LUNA_PATH, modelSchema, finalState(luna, lunaUpdate));
  requireReadable(PLUS_PATH, planSchema, finalState(plus, plusUpdate));
  return [geminiUpdate, lunaUpdate, plusUpdate].filter((change) => change !== null);
}

/** Documento como ficaria depois da gravação (campos com caminho pontuado). */
function finalState(current: Fields | undefined, change: CatalogChange | null): Fields {
  const final = structuredClone(current ?? {});
  for (const [path, value] of Object.entries(change?.fields ?? {})) {
    const keys = path.split('.');
    const last = keys.pop() ?? path;
    const parent = keys.reduce((node, key) => node[key] as Fields, final);
    parent[last] = value;
  }
  return final;
}

/** Recusa documento que o app não conseguiria ler, com os campos inválidos. */
function requireReadable(path: string, schema: z.ZodType, data: Fields): void {
  const parsed = schema.safeParse(data);
  if (parsed.success) return;
  const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')} (${issue.message})`);
  throw new Error(`${path} ilegível pelo catálogo: ${issues.join('; ')}.`);
}

/** `Array.isArray` sem o `any[]`. */
function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function geminiChange(model: Fields | undefined): CatalogChange | null {
  if (model === undefined) throw new Error(`${GEMINI_PATH} não existe.`);
  requireUsable(GEMINI_PATH, model, 'google/gemini-3.1-flash-lite');
  const tier = model['tier'];
  if (tier === 'basic') return null;
  if (tier !== 'standard') {
    throw new Error(`${GEMINI_PATH} está com tier ${show(tier)}; esperado "standard" ou "basic".`);
  }
  return { path: GEMINI_PATH, kind: 'update', from: { tier }, fields: { tier: 'basic' } };
}

function lunaChange(model: Fields | undefined, lunaIds: readonly string[]): CatalogChange | null {
  const other = lunaIds.find((id) => id !== LUNA_ID);
  if (other !== undefined) {
    throw new Error(`models/${other} já aponta para ${LUNA_EDITORIAL.openrouterId}.`);
  }
  if (model === undefined) {
    return {
      path: LUNA_PATH,
      kind: 'create',
      from: {},
      fields: { ...LUNA_EDITORIAL, ...LUNA_SYNCED },
    };
  }

  requireUsable(LUNA_PATH, model, LUNA_EDITORIAL.openrouterId);
  // Só corrige documento já legível: preço ou contexto ausente não é suposto.
  requireReadable(LUNA_PATH, modelSchema, model);
  const edited = Object.entries(LUNA_EDITORIAL).filter(([field, value]) => model[field] !== value);
  if (edited.length === 0) return null;
  return {
    path: LUNA_PATH,
    kind: 'update',
    from: Object.fromEntries(edited.map(([field]) => [field, model[field]])),
    fields: Object.fromEntries(edited),
  };
}

function plusChange(plan: Fields | undefined, luna: Fields | undefined): CatalogChange | null {
  const models = plan?.['models'];
  if (typeof models !== 'object' || models === null || isList(models)) {
    throw new Error(`${PLUS_PATH} ausente ou sem models.`);
  }
  const gpt = (models as Fields)['gpt'];
  if (gpt === LUNA_ID) {
    if (luna === undefined) throw new Error(`${PLUS_PATH} já usa ${LUNA_PATH}, que não existe.`);
    return null;
  }
  if (gpt !== MINI_ID) {
    throw new Error(
      `${PLUS_PATH} está com models.gpt ${show(gpt)}; esperado "${MINI_ID}" ou "${LUNA_ID}".`,
    );
  }
  return {
    path: PLUS_PATH,
    kind: 'update',
    from: { 'models.gpt': gpt },
    fields: { 'models.gpt': LUNA_ID },
  };
}

/** Recusa modelo que o chat não conseguiria usar nos planos. */
function requireUsable(path: string, model: Fields, openrouterId: string): void {
  if (model['openrouterId'] !== openrouterId) {
    throw new Error(`${path} não aponta para ${openrouterId}.`);
  }
  if (model['hidden'] === true) throw new Error(`${path} está oculto.`);
  const modalities = model['inputModalities'];
  if (!isList(modalities) || !modalities.includes('image')) {
    throw new Error(`${path} não aceita imagem.`);
  }
}

/** Valor para o terminal: JSON, ou `(ausente)`. */
export function show(value: unknown): string {
  return value === undefined ? '(ausente)' : JSON.stringify(value);
}

export interface CatalogRead {
  state: CatalogState;
  /** Documentos lidos, por caminho, para detectar edição antes da gravação. */
  docs: ReadonlyMap<string, DocumentSnapshot>;
}

/** Lê os documentos da troca; com `tx`, dentro da transação que vai gravar. */
export async function readCatalogState(db: Firestore, tx?: Transaction): Promise<CatalogRead> {
  const readDoc = (ref: DocumentReference) => (tx ? tx.get(ref) : ref.get());
  const readQuery = (query: Query) => (tx ? tx.get(query) : query.get());
  const [gemini, luna, plus, sameSlug] = await Promise.all([
    readDoc(db.doc(GEMINI_PATH)),
    readDoc(db.doc(LUNA_PATH)),
    readDoc(db.doc(PLUS_PATH)),
    readQuery(db.collection('models').where('openrouterId', '==', LUNA_EDITORIAL.openrouterId)),
  ]);
  return {
    state: {
      gemini: gemini.data(),
      luna: luna.data(),
      plus: plus.data(),
      lunaIds: sameSlug.docs.map((doc) => doc.id),
    },
    docs: new Map([gemini, luna, plus].map((doc) => [doc.ref.path, doc])),
  };
}

/**
 * Grava as mudanças de `read` numa transação que relê e revalida todos os
 * documentos, inclusive os que não serão escritos: o Plus não pode apontar para
 * um Luna que ficou ilegível depois da leitura. Qualquer edição desde então
 * aborta tudo, para valer só o que foi mostrado a quem opera.
 */
export async function applyCatalogChanges(db: Firestore, read: CatalogRead): Promise<void> {
  await db.runTransaction(async (tx) => {
    const current = await readCatalogState(db, tx);
    for (const [path, doc] of current.docs) {
      if (!sameVersion(doc, read.docs.get(path))) {
        throw new Error(`${path} mudou depois da leitura; rode a simulação de novo.`);
      }
    }
    for (const { path, kind, fields } of catalogChanges(current.state)) {
      if (kind === 'create') tx.create(db.doc(path), fields);
      else tx.update(db.doc(path), fields);
    }
  });
}

/** Mesma versão do documento, ou ausente nas duas leituras. */
function sameVersion(current: DocumentSnapshot, before: DocumentSnapshot | undefined): boolean {
  if (current.updateTime === undefined) return before?.updateTime === undefined;
  return before?.updateTime?.isEqual(current.updateTime) ?? false;
}
