import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { indicativeNanoUsd, readModel, readPlan } from '../catalog/catalog';
import { testDb } from '../testing/firestore';
import { seedEmulator } from '../testing/seed-emulator';
import {
  applyCatalogChanges,
  catalogChanges,
  readCatalogState,
  type CatalogState,
} from './basic-tier-catalog';

/** Cada caso sobe um ou dois processos `node`: mais que os 5 s padrão com a máquina cheia. */
const SCRIPT_TIMEOUT_MS = 30_000;

const GEMINI = 'models/gemini-3-1-flash-lite';
const LUNA = 'models/gpt-6-luna';
const PLUS = 'plans/plus';

/** Campos do GPT-6 Luna conferidos em GET /api/v1/models (US$ 0,10/M e US$ 0,50/M). */
const LUNA_FIELDS = {
  openrouterId: 'openai/gpt-6-luna',
  name: 'GPT-6 Luna',
  tier: 'basic',
  contextTokens: 1_050_000,
  promptNanoUsdPerMTokens: 100_000_000,
  completionNanoUsdPerMTokens: 500_000_000,
  inputModalities: ['file', 'image', 'text'],
};

function gemini(overrides: Record<string, unknown> = {}) {
  return {
    openrouterId: 'google/gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash Lite',
    tier: 'standard',
    contextTokens: 1_048_576,
    promptNanoUsdPerMTokens: 250_000_000,
    completionNanoUsdPerMTokens: 1_500_000_000,
    inputModalities: ['text', 'image'],
    ...overrides,
  };
}

function plusModels(gpt: unknown = 'gpt-4-1-mini') {
  return { claude: 'claude-haiku-5-5', gpt, gemini: 'gemini-3-1-flash-lite' };
}

function plusPlan(gpt?: unknown, overrides: Record<string, unknown> = {}) {
  return {
    maxTokens: 2048,
    contextTokens: 16_000,
    allowanceNanoUsd: 1_750_087_505,
    models: plusModels(gpt),
    ...overrides,
  };
}

/** Estado anterior à #146, como a operação o gravou em produção. */
function before(overrides: Partial<CatalogState> = {}): CatalogState {
  return {
    gemini: gemini(),
    luna: undefined,
    plus: plusPlan(),
    lunaIds: [],
    ...overrides,
  };
}

function after(luna: Record<string, unknown> = LUNA_FIELDS): CatalogState {
  return {
    gemini: gemini({ tier: 'basic' }),
    luna,
    plus: plusPlan('gpt-6-luna'),
    lunaIds: ['gpt-6-luna'],
  };
}

describe('catalogChanges (#146)', () => {
  it('muda a faixa do Gemini, cria o Luna e troca só o gpt do Plus', () => {
    expect(catalogChanges(before())).toEqual([
      { path: GEMINI, kind: 'update', from: { tier: 'standard' }, fields: { tier: 'basic' } },
      { path: LUNA, kind: 'create', from: {}, fields: LUNA_FIELDS },
      {
        path: PLUS,
        kind: 'update',
        from: { 'models.gpt': 'gpt-4-1-mini' },
        fields: { 'models.gpt': 'gpt-6-luna' },
      },
    ]);
  });

  it('já aplicado: nada a gravar', () => {
    expect(catalogChanges(after())).toEqual([]);
  });

  it('corrige nome e faixa do Luna existente sem desfazer o que a sincronizarModelos gravou', () => {
    const luna = {
      ...LUNA_FIELDS,
      name: 'Luna',
      tier: 'standard',
      promptNanoUsdPerMTokens: 120_000_000,
    };

    expect(catalogChanges(after(luna))).toEqual([
      {
        path: LUNA,
        kind: 'update',
        from: { name: 'Luna', tier: 'standard' },
        fields: { name: 'GPT-6 Luna', tier: 'basic' },
      },
    ]);
  });

  it('já aplicado, mas com o Luna ilegível: recusa em vez de dizer que está tudo certo', () => {
    expect(() => catalogChanges(after({ ...LUNA_FIELDS, overrides: null }))).toThrow(
      `${LUNA} ilegível pelo catálogo: overrides`,
    );
  });

  it.each<[string, Partial<CatalogState>, string]>([
    ['Gemini ausente', { gemini: undefined }, GEMINI],
    ['Gemini com outro slug', { gemini: gemini({ openrouterId: 'google/outro' }) }, GEMINI],
    ['Gemini oculto', { gemini: gemini({ hidden: true }) }, GEMINI],
    ['Gemini em faixa inesperada', { gemini: gemini({ tier: 'premium' }) }, 'premium'],
    ['Gemini sem faixa', { gemini: gemini({ tier: undefined }) }, GEMINI],
    ['Luna com outro slug', { luna: { ...LUNA_FIELDS, openrouterId: 'openai/outro' } }, LUNA],
    ['Luna oculto', { luna: { ...LUNA_FIELDS, hidden: true } }, LUNA],
    ['Luna sem imagem', { luna: { ...LUNA_FIELDS, inputModalities: ['text'] } }, LUNA],
    ['Luna com preço inválido', { luna: { ...LUNA_FIELDS, promptNanoUsdPerMTokens: '1' } }, LUNA],
    ['Luna com contexto zero', { luna: { ...LUNA_FIELDS, contextTokens: 0 } }, LUNA],
    ['Luna com overrides nulo', { luna: { ...LUNA_FIELDS, overrides: null } }, 'overrides'],
    ['Luna sem nome', { luna: { ...LUNA_FIELDS, name: undefined } }, 'name'],
    ['Luna sem contexto', { luna: { ...LUNA_FIELDS, contextTokens: undefined } }, 'contextTokens'],
    ['Gemini com overrides nulo', { gemini: gemini({ overrides: null }) }, 'overrides'],
    ['Plus sem maxTokens', { plus: plusPlan(undefined, { maxTokens: undefined }) }, 'maxTokens'],
    ['Plus com accumulation inválido', { plus: plusPlan(undefined, { accumulation: {} }) }, PLUS],
    ['Luna cadastrado com outro id', { lunaIds: ['luna'] }, 'models/luna'],
    ['Plus ausente', { plus: undefined }, PLUS],
    ['Plus sem models', { plus: { maxTokens: 2048 } }, PLUS],
    ['Plus com models em lista', { plus: { models: ['gpt-4-1-mini'] } }, PLUS],
    ['Plus com outro GPT', { plus: { models: plusModels('gpt-6-3-astra') } }, 'gpt-6-3-astra'],
    ['Plus sem GPT', { plus: { models: { claude: 'claude-haiku-5-5' } } }, PLUS],
    ['Plus no Luna sem o modelo', { plus: { models: plusModels('gpt-6-luna') } }, LUNA],
  ])('recusa %s', (_caso, overrides, message) => {
    expect(() => catalogChanges(before(overrides))).toThrow(message);
  });
});

describe(
  'script update-basic-tier-catalog no emulador (#146)',
  { timeout: SCRIPT_TIMEOUT_MS },
  () => {
    const db = testDb();
    const script = fileURLToPath(
      new URL('../../scripts/update-basic-tier-catalog.ts', import.meta.url),
    );

    /** Roda o script de verdade; o FIRESTORE_EMULATOR_HOST vem do `emulators:exec`. */
    function run(...args: string[]): Promise<{ code: number; output: string }> {
      return new Promise((resolve) => {
        execFile(process.execPath, [script, ...args], (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
          resolve({ code, output: stdout + stderr });
        });
      });
    }
    const simulate = () => run('--project', 'demo-ai-chat');
    const apply = () => run('--apply', '--project', 'demo-ai-chat');

    /** Dados e `updateTime` dos três documentos: qualquer gravação muda o resultado. */
    async function snapshot() {
      const docs = await db.getAll(db.doc(GEMINI), db.doc(LUNA), db.doc(PLUS));
      return docs.map((doc) => ({ data: doc.data(), updateTime: doc.updateTime?.valueOf() }));
    }

    beforeEach(async () => {
      await db.recursiveDelete(db.collection('models'));
      await seedEmulator(db, process.env);
      await db.doc(LUNA).delete();
      await db.doc(GEMINI).update({ tier: 'standard' });
      await db.doc(PLUS).update({ 'models.gpt': 'gpt-4-1-mini' });
    });

    it('simulação: mostra o estado atual e as mudanças, sem gravar', async () => {
      const initial = await snapshot();

      const { code, output } = await simulate();

      expect(code, output).toBe(0);
      expect(output).toContain('Estado atual');
      expect(output).toContain('tier: "standard" → "basic"');
      expect(output).toContain('models.gpt: "gpt-4-1-mini" → "gpt-6-luna"');
      expect(output).toContain('openrouterId: (ausente) → "openai/gpt-6-luna"');
      expect(output).toContain('Simulação: nada gravado');
      expect(await snapshot()).toEqual(initial);
    });

    it('--apply: grava só o previsto, em formato que o catálogo aceita', async () => {
      const [geminiBefore, , plusBefore] = await snapshot();

      const { code, output } = await apply();

      expect(code, output).toBe(0);
      const [geminiAfter, lunaAfter, plusAfter] = await snapshot();
      expect(geminiAfter?.data).toEqual({ ...geminiBefore?.data, tier: 'basic' });
      expect(lunaAfter?.data).toEqual(LUNA_FIELDS);
      expect(plusAfter?.data).toEqual({ ...plusBefore?.data, models: plusModels('gpt-6-luna') });

      // Schema de produção (`catalog.ts`): os três documentos são lidos sem 503.
      const plan = await readPlan(db, 'plus');
      const luna = await readModel(db, plan.models.gpt ?? '');
      expect(luna).toMatchObject(LUNA_FIELDS);
      expect((await readModel(db, 'gemini-3-1-flash-lite')).tier).toBe('basic');
      // Teto da faixa básica (bloco 3): 1.000 µUSD por mensagem típica.
      expect(indicativeNanoUsd(luna)).toBeLessThanOrEqual(1_000_000);
    });

    it('execução repetida: não grava de novo', async () => {
      await apply();
      const applied = await snapshot();

      const { code, output } = await apply();

      expect(code, output).toBe(0);
      expect(output).toContain('nada a gravar');
      expect(await snapshot()).toEqual(applied);
    });

    it('estado inesperado: aborta com mensagem clara e não grava nada', async () => {
      await db.doc(PLUS).update({ 'models.gpt': 'gpt-6-3-astra' });
      const initial = await snapshot();

      const { code, output } = await apply();

      expect(code).toBe(1);
      expect(output).toContain('Abortado, nada gravado: plans/plus');
      expect(output).toContain('gpt-6-3-astra');
      expect(await snapshot()).toEqual(initial);
    });

    it.each<[string, () => Promise<unknown>, string]>([
      [
        'Luna existente com overrides nulo',
        () => db.doc(LUNA).set({ ...LUNA_FIELDS, overrides: null }),
        `${LUNA} ilegível pelo catálogo: overrides`,
      ],
      [
        'Luna existente sem campo obrigatório',
        () => {
          const { contextTokens, ...partial } = LUNA_FIELDS;
          expect(contextTokens).toBeDefined();
          return db.doc(LUNA).set(partial);
        },
        `${LUNA} ilegível pelo catálogo: contextTokens`,
      ],
      [
        'plano com formato inválido',
        () => db.doc(PLUS).update({ maxTokens: 'muito' }),
        `${PLUS} ilegível pelo catálogo: maxTokens`,
      ],
    ])('%s: aborta sem nenhuma escrita', async (_caso, prepare, message) => {
      await prepare();
      const initial = await snapshot();

      const { code, output } = await apply();

      expect(code, output).toBe(1);
      expect(output).toContain('Abortado, nada gravado');
      expect(output).toContain(message);
      expect(await snapshot()).toEqual(initial);
    });

    it('Luna já cadastrado com outro id: aborta', async () => {
      await db.doc('models/luna').set(LUNA_FIELDS);

      const { code, output } = await apply();

      expect(code).toBe(1);
      expect(output).toContain('models/luna');
    });

    it('exige o projeto', async () => {
      const { code, output } = await run();

      expect(code).toBe(1);
      expect(output).toContain('--project');
    });

    /** Luna já cadastrado e certo: é lido, mas fica fora das escritas. */
    const lunaReady = () => db.doc(LUNA).set(LUNA_FIELDS);
    const geminiReady = () => db.doc(GEMINI).update({ tier: 'basic' });
    const plusReady = async () => {
      await lunaReady();
      await db.doc(PLUS).update({ 'models.gpt': 'gpt-6-luna' });
    };

    it.each<[string, () => Promise<unknown>, () => Promise<unknown>, string]>([
      [
        'Luna fora das escritas fica ilegível',
        lunaReady,
        () => db.doc(LUNA).update({ overrides: null }),
        LUNA,
      ],
      [
        'Luna fora das escritas é ocultado',
        lunaReady,
        () => db.doc(LUNA).update({ hidden: true }),
        LUNA,
      ],
      ['Luna fora das escritas é apagado', lunaReady, () => db.doc(LUNA).delete(), LUNA],
      [
        'Gemini fora das escritas fica ilegível',
        geminiReady,
        () => db.doc(GEMINI).update({ overrides: null }),
        GEMINI,
      ],
      [
        'Plus fora das escritas volta ao Mini',
        plusReady,
        () => db.doc(PLUS).update({ 'models.gpt': 'gpt-4-1-mini' }),
        PLUS,
      ],
      [
        'Luna é criado por outra pessoa',
        () => Promise.resolve(),
        () => db.doc(LUNA).set(LUNA_FIELDS),
        LUNA,
      ],
      [
        'Luna é cadastrado com outro id',
        lunaReady,
        () => db.doc('models/luna').set(LUNA_FIELDS),
        'models/luna',
      ],
      [
        'Plus a atualizar é editado',
        () => Promise.resolve(),
        () => db.doc(PLUS).update({ label: 'Editado' }),
        PLUS,
      ],
    ])(
      '%s entre a leitura e a gravação: aborta sem escrita parcial',
      async (_caso, prepare, edit, message) => {
        await prepare();
        const read = await readCatalogState(db);
        expect(catalogChanges(read.state)).not.toEqual([]);
        await edit();
        const edited = await snapshot();

        await expect(applyCatalogChanges(db, read)).rejects.toThrow(message);

        expect(await snapshot()).toEqual(edited);
      },
    );

    it('Luna fora das escritas e intacto: grava só o Gemini e o Plus', async () => {
      await lunaReady();
      const [, lunaBefore] = await snapshot();
      const read = await readCatalogState(db);

      await applyCatalogChanges(db, read);

      const [geminiAfter, lunaAfter, plusAfter] = await snapshot();
      expect(geminiAfter?.data?.['tier']).toBe('basic');
      expect(lunaAfter).toEqual(lunaBefore);
      expect(plusAfter?.data?.['models']).toEqual(plusModels('gpt-6-luna'));
    });
  },
);
