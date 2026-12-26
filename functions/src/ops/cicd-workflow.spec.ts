// Invariantes do pipeline de CI/CD (#66). Não há como rodar o GitHub Actions
// aqui, então o teste lê o YAML e confere a estrutura que protege produção:
// PR só roda CI, a tag e o deploy dependem da CI, o deploy passa pelo
// environment `production` (aprovação do dono), publica o SHA validado e
// segue a ordem da #48.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import * as publishedFunctions from '../index';

const WORKFLOWS = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

interface Concurrency {
  group: string;
  'cancel-in-progress': boolean | string;
}

interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  concurrency?: Concurrency;
  outputs?: Record<string, string>;
  steps: Step[];
}

interface Workflow {
  name: string;
  'run-name'?: string;
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: Concurrency;
  jobs: Record<string, Job>;
}

const workflow = parse(readFileSync(`${WORKFLOWS}ci-cd.yml`, 'utf8')) as Workflow;
const ON_MAIN_PUSH = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
const CI_JOBS = ['versao', 'auditoria', 'lint', 'api', 'web'];
/**
 * Deploy filtrado por função (#111): o CLI aborta o deploy não interativo do
 * codebase inteiro enquanto existirem as funções antigas removidas do código.
 */
const FUNCTIONS_PREFIX = 'functions:ai-chat:';
const FUNCTIONS_ONLY = [
  'api',
  'reconcileReservations',
  'completeAccountDeletions',
  'sincronizarModelos',
]
  .map((name) => `${FUNCTIONS_PREFIX}${name}`)
  .join(',');

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} não encontrado no ci-cd.yml`);
  return value;
}

function job(id: string): Job {
  return required(workflow.jobs[id], `job ${id}`);
}

function needsOf(target: Job): string[] {
  return target.needs === undefined ? [] : [target.needs].flat().sort();
}

function stepIndex(target: Job, name: string): number {
  const index = target.steps.findIndex((step) => step.name === name);
  expect(index, `step "${name}"`).toBeGreaterThanOrEqual(0);
  return index;
}

function runOf(target: Job, name: string): string {
  return required(target.steps[stepIndex(target, name)]?.run, `run do step "${name}"`);
}

const deploy = job('deploy');
const tag = job('tag');

describe('pipeline de CI/CD', () => {
  it('ci-cd.yml, chamado CI/CD, mais só o leve do título do PR (#117)', () => {
    expect(workflow.name).toBe('CI/CD');
    expect(readdirSync(WORKFLOWS).sort()).toEqual(['ci-cd.yml', 'pr-title.yml']);
  });

  it('não reexecuta a CI quando só o título do PR muda (#117)', () => {
    // `pull_request` sem `types` = opened, synchronize e reopened; `edited`
    // ficaria no workflow leve, senão cancelaria a CI do mesmo PR.
    expect(workflow.on['pull_request']).toBeNull();
  });

  it('roda em PR, em push na main e por disparo manual', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
    expect(workflow.on['push']).toEqual({ branches: ['main'] });
  });

  it('tem os jobs do grafo combinado com o dono', () => {
    const names = Object.fromEntries(Object.entries(workflow.jobs).map(([id, j]) => [id, j.name]));
    expect(names).toEqual({
      versao: 'Calcular versão',
      auditoria: 'Auditar dependências',
      lint: 'Lint',
      api: 'Build and Test API',
      web: 'Build and Test Web',
      tag: 'Criar tag da versão',
      deploy: 'Deploy to Firebase',
    });
  });

  it('versão, auditoria e lint rodam em paralelo; os builds dependem dos três', () => {
    for (const id of ['versao', 'auditoria', 'lint']) expect(needsOf(job(id)), id).toEqual([]);
    for (const id of ['api', 'web']) {
      expect(needsOf(job(id)), id).toEqual(['auditoria', 'lint', 'versao']);
    }
  });

  it('nega tudo por padrão; só o job da tag escreve no repositório', () => {
    expect(workflow.permissions).toEqual({});
    for (const [id, j] of Object.entries(workflow.jobs)) {
      expect(j.permissions, id).toEqual({ contents: id === 'tag' ? 'write' : 'read' });
    }
  });

  it('só cancela execução antiga em PR, nunca em push na main', () => {
    expect(String(workflow.concurrency?.['cancel-in-progress'])).toBe(
      "${{ github.event_name == 'pull_request' }}",
    );
    expect(workflow.concurrency?.group).toContain('github.run_id');
  });

  it('nenhum job além do deploy usa secret ou environment', () => {
    for (const [id, j] of Object.entries(workflow.jobs)) {
      if (id === 'deploy') continue;
      expect(JSON.stringify(j), id).not.toMatch(/secrets\./);
      expect(j.environment, id).toBeUndefined();
    }
  });

  describe('etapas da CI', () => {
    it('lint: instalação, formatação, lint e tipos', () => {
      const lint = job('lint');
      expect(runOf(lint, 'Instalar dependências')).toBe('npm ci');
      expect(runOf(lint, 'Formatação')).toBe('npm run format:check');
      expect(runOf(lint, 'Lint')).toBe('npm run lint');
      expect(runOf(lint, 'Tipos')).toBe('npm run typecheck');
    });

    it('auditoria das dependências de produção', () => {
      expect(runOf(job('auditoria'), 'Auditar dependências de produção')).toMatch(
        /^npm audit --omit=dev --audit-level=/,
      );
    });

    it('API: testes do contrato e das Functions e build das Functions', () => {
      const api = job('api');
      expect(runOf(api, 'Instalar dependências')).toBe('npm ci');
      expect(runOf(api, 'Testes do contrato (shared)')).toBe('npm test -w shared');
      expect(runOf(api, 'Testes das Functions')).toBe('npm test -w functions');
      expect(runOf(api, 'Build das Functions')).toBe('npm run build -w functions');
    });

    it('web: testes e build com a versão calculada no run', () => {
      const web = job('web');
      expect(runOf(web, 'Instalar dependências')).toBe('npm ci');
      expect(runOf(web, 'Testes do web')).toBe('npm test -w web');
      const build = web.steps[stepIndex(web, 'Build do web')];
      expect(build?.run).toContain('--define');
      expect(build?.env).toEqual({ VERSION: '${{ needs.versao.outputs.version }}' });
    });

    it('web: testes de layout em Chromium headless, depois dos testes em jsdom (#95)', () => {
      const web = job('web');
      expect(runOf(web, 'Instalar o Chromium')).toBe(
        'npm exec -w web -- playwright install --with-deps --only-shell chromium',
      );
      expect(runOf(web, 'Testes de layout do web')).toBe('npm run test:layout -w web');
      const order = ['Testes do web', 'Instalar o Chromium', 'Testes de layout do web'].map(
        (name) => stepIndex(web, name),
      );
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('calcula a versão com o histórico e as tags e expõe a saída', () => {
      const versao = job('versao');
      const checkout = versao.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
      expect(checkout?.with).toMatchObject({ 'fetch-depth': 0 });
      expect(runOf(versao, 'Calcular a versão')).toContain(
        'node functions/scripts/next-version.ts',
      );
      expect(versao.outputs?.['version']).toBe('${{ steps.calc.outputs.version }}');
    });
  });

  it('artefatos do build sobrescrevem os da tentativa anterior (Re-run all jobs)', () => {
    const uploads = Object.values(workflow.jobs)
      .flatMap((j) => j.steps)
      .filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(uploads.map((s) => s.with?.['name'])).toEqual([
      'functions-${{ github.sha }}',
      'web-${{ github.sha }}',
    ]);
    for (const upload of uploads) expect(upload.with?.['overwrite'], upload.name).toBe(true);
  });

  describe('job da tag', () => {
    it('só em push na main, depois da versão e dos builds', () => {
      expect(tag.if).toBe(ON_MAIN_PUSH);
      expect(needsOf(tag)).toEqual(['api', 'auditoria', 'lint', 'versao', 'web']);
    });

    it('é serializado, marca o SHA validado e falha se a tag já existir em outro commit', () => {
      expect(tag.concurrency).toEqual({ group: 'tag-main', 'cancel-in-progress': false });
      const script = runOf(tag, 'Criar a tag anotada');
      expect(script).toContain('GITHUB_SHA');
      expect(script).toContain('::error::');
    });
  });

  describe('job de deploy', () => {
    it('passa pelo environment production e depende de todos os outros jobs', () => {
      expect(deploy.environment).toBe('production');
      expect(needsOf(deploy)).toEqual([...CI_JOBS, 'tag'].sort());
    });

    it('só roda em push na main e herda o sucesso das dependências', () => {
      // Sem always()/failure()/cancelled(), o GitHub exige success() das needs.
      expect(deploy.if).toBe(ON_MAIN_PUSH);
    });

    it('é serializado e não cancela deploy em andamento', () => {
      expect(deploy.concurrency).toEqual({
        group: 'deploy-production',
        'cancel-in-progress': false,
      });
    });

    it('faz checkout do SHA validado e usa o build da mesma execução', () => {
      const checkout = deploy.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
      expect(checkout?.with).toMatchObject({
        ref: '${{ github.sha }}',
        'persist-credentials': false,
      });
      const downloads = deploy.steps.filter((s) =>
        s.uses?.startsWith('actions/download-artifact@'),
      );
      expect(downloads.map((s) => s.with?.['name'])).toEqual([
        'functions-${{ github.sha }}',
        'web-${{ github.sha }}',
      ]);
    });

    it('confere obsolescência e o build antes de autenticar, e publica na ordem da #48', () => {
      const order = [
        'Conferir se o commit ainda é a ponta da main',
        'Conferir o build da CI',
        'Autenticar no Google Cloud',
        'Deploy das regras e índices do Firestore',
        'Aguardar índices e TTL do Firestore',
        'Deploy das regras do Storage',
        'Gravar BILLING_ENABLED das Functions',
        'Deploy das Functions',
        'Validar a API publicada',
        'Deploy do Hosting',
        'Remover a credencial do runner',
      ].map((name) => stepIndex(deploy, name));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('só o passo de autenticação lê o secret, e a limpeza roda sempre no fim', () => {
      const withSecret = deploy.steps.filter((s) => JSON.stringify(s).includes('secrets.'));
      expect(withSecret.map((s) => s.name)).toEqual(['Autenticar no Google Cloud']);
      const last = deploy.steps.at(-1);
      expect(last?.name).toBe('Remover a credencial do runner');
      expect(last?.if).toBe('always()');
    });

    it('valida a API publicada na função api (#111)', () => {
      const run = runOf(deploy, 'Validar a API publicada');
      expect(run).toContain('cloudfunctions.net/api/catalog');
      expect(run).not.toContain('chatApi');
    });

    it('publica as Functions filtradas por função, sem --force (#111)', () => {
      const run = runOf(deploy, 'Deploy das Functions');
      expect(run).toContain('--non-interactive');
      expect(run).not.toContain('--force');
      expect(run).toContain(`--only ${FUNCTIONS_ONLY}`);
    });

    it('lista no --only exatamente as funções exportadas pelo index.ts (#111)', () => {
      const run = runOf(deploy, 'Deploy das Functions');
      const only = required(/--only (\S+)/.exec(run)?.[1], '--only das Functions');
      const listed = only.split(',').map((target) => {
        expect(target.startsWith(FUNCTIONS_PREFIX), target).toBe(true);
        return target.slice(FUNCTIONS_PREFIX.length);
      });
      const exported = Object.entries(publishedFunctions)
        .filter(([, value]) => typeof value === 'function' && '__endpoint' in value)
        .map(([name]) => name);
      expect(exported.length).toBeGreaterThan(0);
      expect(
        listed.filter((name) => !exported.includes(name)),
        'na lista e não exportada',
      ).toEqual([]);
      expect(
        exported.filter((name) => !listed.includes(name)),
        'exportada e fora da lista',
      ).toEqual([]);
      expect(new Set(listed).size, 'nome repetido na lista').toBe(listed.length);
    });

    it('não muda projeto nem alvos', () => {
      const runs = deploy.steps.map((s) => s.run ?? '').join('\n');
      expect(runs).toContain('--only firestore:rules,firestore:indexes');
      expect(runs).toContain(`--only ${FUNCTIONS_ONLY}`);
      expect(runs).toContain('--only hosting:javi-chat');
      expect(JSON.stringify(deploy)).toContain('aichat-a7bbe');
      expect(runs.match(/--project "\$FIREBASE_PROJECT"/g)).toHaveLength(4);
    });

    it('publica as storage.rules antes das Functions que gravam as imagens (#126)', () => {
      const run = runOf(deploy, 'Deploy das regras do Storage');
      expect(run).toContain('--only storage');
      expect(run).toContain('--non-interactive');
    });
  });

  describe('BILLING_ENABLED no deploy (#10)', () => {
    const STEP = 'Gravar BILLING_ENABLED das Functions';
    const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

    /** Roda o `run` do passo como o GitHub (`bash -eo pipefail`), num diretório vazio. */
    function runStep(value: string | undefined) {
      const dir = mkdtempSync(join(tmpdir(), 'billing-enable-'));
      try {
        mkdirSync(join(dir, 'functions'));
        const env: Record<string, string> = {
          PATH: process.env['PATH'] ?? '',
          FIREBASE_PROJECT: 'aichat-a7bbe',
          ...(value === undefined ? {} : { BILLING_ENABLE: value }),
        };
        const result = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-eo', 'pipefail', '-c', runOf(deploy, STEP)],
          {
            cwd: dir,
            env,
            encoding: 'utf8',
          },
        );
        const file = join(dir, 'functions', '.env.aichat-a7bbe');
        return {
          status: result.status,
          output: `${result.stdout}${result.stderr}`,
          content: existsSync(file) ? readFileSync(file, 'utf8') : undefined,
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it('lê só a variável de repositório BILLING_ENABLE, pelo env do passo, sem segredo', () => {
      const step = deploy.steps[stepIndex(deploy, STEP)];
      expect(step?.env).toEqual({ BILLING_ENABLE: '${{ vars.BILLING_ENABLE }}' });
      const run = runOf(deploy, STEP);
      expect(run).not.toContain('${{');
      expect(run).not.toMatch(/\becho\b|set -x|xtrace|\bprintenv\b/);
      expect(JSON.stringify(step)).not.toContain('secrets.');
    });

    it('liga só com o valor exato true', () => {
      expect(runStep('true')).toEqual({
        status: 0,
        output: '',
        content: 'BILLING_ENABLED=true\n',
      });
    });

    it.each([['TRUE'], ['True'], ['true '], [' true'], ['1'], ['yes'], ['false'], ['']])(
      'qualquer outro valor desliga (%j), sem imprimir nada',
      (value) => {
        expect(runStep(value)).toEqual({
          status: 0,
          output: '',
          content: 'BILLING_ENABLED=false\n',
        });
      },
    );

    it('variável ausente desliga', () => {
      expect(runStep(undefined)).toMatchObject({ status: 0, content: 'BILLING_ENABLED=false\n' });
    });

    it('o arquivo gerado não é versionado', () => {
      const file = 'functions/.env.aichat-a7bbe';
      const git = (cwd: string, ...args: string[]) =>
        spawnSync('git', args, { cwd, encoding: 'utf8' }).status;
      // A regra do .gitignore vale também numa cópia do código sem `.git`: é
      // conferida num repositório vazio com o mesmo arquivo.
      const empty = mkdtempSync(join(tmpdir(), 'gitignore-'));
      try {
        expect(git(empty, 'init', '-q')).toBe(0);
        copyFileSync(join(ROOT, '.gitignore'), join(empty, '.gitignore'));
        expect(git(empty, 'check-ignore', '-q', file)).toBe(0);
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
      // Já o índice só existe no clone; na CI ele é obrigatório.
      const cloned = existsSync(join(ROOT, '.git'));
      if (process.env['CI']) expect(cloned).toBe(true);
      // 1 é "fora do índice"; outro código seria falha do git.
      if (cloned) expect(git(ROOT, 'ls-files', '--error-unmatch', file)).toBe(1);
      expect(readFileSync(join(ROOT, '.gitignore'), 'utf8')).toContain(
        'functions/.env.aichat-a7bbe',
      );
    });
  });
});

describe('workflow do título do PR (#117)', () => {
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
  const prTitle = parse(readFileSync(`${WORKFLOWS}pr-title.yml`, 'utf8')) as Workflow;
  const check = required(prTitle.jobs['titulo'], 'job titulo do pr-title.yml');
  const STEP = 'Validar o título do PR';

  it('roda em PR aberto, atualizado, reaberto ou com o título editado, e só nisso', () => {
    expect(prTitle.name).toBe('Título do PR');
    expect(prTitle.on).toEqual({
      pull_request: { types: ['opened', 'edited', 'synchronize', 'reopened'] },
    });
  });

  it('um job só, leve, sem segredo, environment nem escrita', () => {
    expect(Object.keys(prTitle.jobs)).toEqual(['titulo']);
    expect(check.name).toBe('Validar título do PR');
    expect(prTitle.permissions).toEqual({});
    expect(check.permissions).toEqual({ contents: 'read' });
    expect(check.environment).toBeUndefined();
    expect(check.needs).toBeUndefined();
    expect(JSON.stringify(prTitle)).not.toMatch(/secrets\.|npm (ci|install)/);
  });

  it('edição nova do mesmo PR cancela a validação antiga, sem tocar na CI/CD', () => {
    expect(prTitle.concurrency).toEqual({
      group: 'pr-title-${{ github.event.pull_request.number }}',
      'cancel-in-progress': true,
    });
    expect(prTitle.concurrency?.group).not.toBe(workflow.concurrency?.group);
  });

  it('lê o título pelo env do passo, sem interpolar ${{ }} no run (injeção)', () => {
    const step = check.steps[stepIndex(check, STEP)];
    expect(step?.env).toEqual({ PR_TITLE: '${{ github.event.pull_request.title }}' });
    const run = runOf(check, STEP);
    expect(run).toBe('node functions/scripts/check-pr-title.ts');
    for (const s of check.steps) expect(s.run ?? '', s.name).not.toContain('${{');
  });

  it('checkout sem credencial persistida, antes da validação', () => {
    const index = check.steps.findIndex((s) => s.uses?.startsWith('actions/checkout@'));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(check.steps[index]?.with).toMatchObject({ 'persist-credentials': false });
    expect(index).toBeLessThan(stepIndex(check, STEP));
  });

  /** Roda o script do passo como o GitHub, com o título no env. */
  function runCheck(title: string | undefined) {
    const env: Record<string, string> = {
      PATH: process.env['PATH'] ?? '',
      ...(title === undefined ? {} : { PR_TITLE: title }),
    };
    const result = spawnSync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', '-c', runOf(check, STEP)],
      {
        cwd: ROOT,
        env,
        encoding: 'utf8',
      },
    );
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  }

  it('passa com título no padrão', () => {
    const result = runCheck('chore(#117): padronizar títulos de PR e squash merges');
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('Título do PR no padrão');
  });

  it.each([
    ['[Feature] - Reestruturar a tela Minha conta'],
    ['feat: sem issue'],
    ['$(touch /tmp/pr-title-injecao) `id`'],
  ])('falha com título fora do padrão (%j), com anotação de erro', (title) => {
    const result = runCheck(title);
    expect(result.status).toBe(1);
    expect(result.output).toContain('::error');
    expect(result.output).toContain('tipo(#N): descrição');
  });

  it('falha sem título', () => {
    expect(runCheck(undefined).status).toBe(1);
  });
});
