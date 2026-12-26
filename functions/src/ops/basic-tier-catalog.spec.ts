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

/** Estado anterior à #146, como a operação o gravou em produção. */
function before(overrides: Partial<CatalogState> = {}): CatalogState {
  return {
    gemini: gemini(),
    luna: undefined,
    plus: { maxTokens: 2048, models: plusModels() },
    lunaIds: [],
    ...overrides,
  };
}

function after(luna: Record<string, unknown> = LUNA_FIELDS): CatalogState {
  return {
    gemini: gemini({ tier: 'basic' }),
    luna,
    plus: { maxTokens: 2048, models: plusModels('gpt-6-luna') },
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

  it('completa o Luna existente sem desfazer o que a sincronizarModelos gravou', () => {
    const luna = {
      ...LUNA_FIELDS,
      contextTokens: undefined,
      tier: 'standard',
      promptNanoUsdPerMTokens: 120_000_000,
    };

    expect(catalogChanges(after(luna))).toEqual([
      {
        path: LUNA,
        kind: 'update',
        from: { tier: 'standard' },
        fields: { tier: 'basic', contextTokens: 1_050_000 },
      },
    ]);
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

    it('documento editado depois da leitura: o lote inteiro falha', async () => {
      const read = await readCatalogState(db);
      const changes = catalogChanges(read.state);
      await db.doc(PLUS).update({ label: 'Plus editado' });
      const edited = await snapshot();

      await expect(applyCatalogChanges(db, read, changes)).rejects.toThrow();

      expect(await snapshot()).toEqual(edited);
    });
  },
);
