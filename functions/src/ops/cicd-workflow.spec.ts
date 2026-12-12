// Invariantes do pipeline de CI/CD (#66). Não há como rodar o GitHub Actions
// aqui, então o teste lê o YAML e confere a estrutura que protege produção:
// PR só roda CI, o deploy depende da CI, passa pelo environment `production`
// (aprovação do dono), publica o SHA validado e segue a ordem da #48.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const WORKFLOWS = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean | string };
  steps: Step[];
}

interface Workflow {
  name: string;
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean | string };
  jobs: Record<string, Job>;
}

const workflow = parse(readFileSync(`${WORKFLOWS}ci.yml`, 'utf8')) as Workflow;
const jobs = Object.entries(workflow.jobs);
const deploy = required(
  jobs.find(([, job]) => job.environment !== undefined)?.[1],
  'job de deploy (com environment)',
);
const ciJobs = jobs.filter(([, job]) => job !== deploy);

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} não encontrado no ci.yml`);
  return value;
}

function stepIndex(job: Job, name: string): number {
  const index = job.steps.findIndex((step) => step.name === name);
  expect(index, `step "${name}"`).toBeGreaterThanOrEqual(0);
  return index;
}

function needsOf(job: Job): string[] {
  return job.needs === undefined ? [] : [job.needs].flat();
}

describe('pipeline de CI/CD', () => {
  it('é um workflow só, chamado CI/CD, sem o deploy.yml antigo', () => {
    expect(workflow.name).toBe('CI/CD');
    expect(existsSync(`${WORKFLOWS}deploy.yml`)).toBe(false);
  });

  it('roda em PR, push na main e disparo manual', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
    expect(workflow.on['push']).toEqual({ branches: ['main'] });
  });

  it('nega tudo por padrão e declara permissões mínimas em cada job', () => {
    expect(workflow.permissions).toEqual({});
    for (const [id, job] of jobs) {
      expect(job.permissions, id).toEqual({ contents: 'read' });
    }
  });

  it('mantém o check obrigatório da main com as etapas nomeadas da CI', () => {
    const ci = required(workflow.jobs['verificar'], 'job verificar');
    expect(ci.name).toBe('Lint, testes e build');
    const runs: Record<string, string | undefined> = Object.fromEntries(
      ci.steps.map((s) => [s.name ?? '', s.run]),
    );
    expect(runs).toMatchObject({
      'Instalar dependências': 'npm ci',
      Formatação: 'npm run format:check',
      Lint: 'npm run lint',
      Tipos: 'npm run typecheck',
      Testes: 'npm test',
      Build: 'npm run build',
    });
  });

  it('só cancela execução antiga em PR, nunca em push ou disparo manual', () => {
    expect(String(workflow.concurrency?.['cancel-in-progress'])).toBe(
      "${{ github.event_name == 'pull_request' }}",
    );
    expect(workflow.concurrency?.group).toContain('github.run_id');
  });

  it('nenhum job de CI usa secret nem environment', () => {
    expect(ciJobs.length).toBeGreaterThan(0);
    for (const [id, job] of ciJobs) {
      expect(JSON.stringify(job), id).not.toMatch(/secrets\./);
      expect(job.environment, id).toBeUndefined();
    }
  });

  describe('job de deploy', () => {
    it('passa pelo environment production e depende de todos os jobs de CI', () => {
      expect(deploy.environment).toBe('production');
      expect(needsOf(deploy).sort()).toEqual(ciJobs.map(([id]) => id).sort());
    });

    it('só roda na main, fora de PR, e herda o sucesso das dependências', () => {
      const condition = deploy.if ?? '';
      expect(condition).toContain("github.ref == 'refs/heads/main'");
      expect(condition).toContain("github.event_name == 'push'");
      expect(condition).toContain("github.event_name == 'workflow_dispatch'");
      expect(condition).not.toContain('pull_request');
      // Sem always()/failure()/cancelled(), o GitHub exige success() das needs.
      expect(condition).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)/);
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
      expect(deploy.steps.some((s) => s.uses?.startsWith('actions/download-artifact@'))).toBe(true);
    });

    it('confere obsolescência e o build antes de autenticar, e publica na ordem da #48', () => {
      const order = [
        'Conferir se o commit ainda é a ponta da main',
        'Conferir o build da CI',
        'Autenticar no Google Cloud',
        'Deploy das regras e índices do Firestore',
        'Aguardar índices e TTL do Firestore',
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

    it('não muda projeto nem alvos', () => {
      const runs = deploy.steps.map((s) => s.run ?? '').join('\n');
      expect(runs).toContain('--only firestore:rules,firestore:indexes');
      expect(runs).toContain('--only functions:ai-chat');
      expect(runs).toContain('--only hosting:ai-chat-javi');
      expect(JSON.stringify(workflow)).toContain('aichat-a7bbe');
      expect(runs.match(/--project "\$FIREBASE_PROJECT"/g)).toHaveLength(3);
    });
  });
});
