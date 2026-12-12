import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bumpFor, latestVersionTag, nextVersion, resolveVersion } from './next-version';

describe('bumpFor', () => {
  it('feat sobe o minor', () => {
    expect(bumpFor('feat(#12): adiciona saldo')).toBe('minor');
    expect(bumpFor('feat: sem issue')).toBe('minor');
  });

  it('fix e os demais tipos sobem o patch', () => {
    for (const message of [
      'fix(#3): corrige envio',
      'docs(#4): atualiza README',
      'chore(#5): ajusta CI',
      'Merge pull request #63 from javi-technology/issue-62',
      'first commit',
    ]) {
      expect(bumpFor(message), message).toBe('patch');
    }
  });

  it('`!` depois do tipo ou BREAKING CHANGE no corpo sobe o major', () => {
    expect(bumpFor('feat(#9)!: troca o contrato')).toBe('major');
    expect(bumpFor('fix!: remove rota')).toBe('major');
    expect(bumpFor('fix(#9): ajusta\n\nBREAKING CHANGE: muda o formato do erro')).toBe('major');
    expect(bumpFor('chore(#9): ajusta\n\nBREAKING-CHANGE: idem')).toBe('major');
  });

  it('não confunde `!` ou BREAKING CHANGE no meio do texto', () => {
    expect(bumpFor('fix(#9): corrige o aviso "pare!": texto')).toBe('patch');
    expect(bumpFor('docs(#9): explica o que é um BREAKING CHANGE')).toBe('patch');
  });
});

describe('latestVersionTag', () => {
  it('escolhe a maior vX.Y.Z pela ordem numérica e ignora outras tags', () => {
    expect(
      latestVersionTag(['v1.2.0', 'v1.10.0', 'v1.9.3', 'release', 'v2.0', 'v3.0.0-rc.1']),
    ).toEqual({ major: 1, minor: 10, patch: 0 });
  });

  it('sem tag de versão devolve null', () => {
    expect(latestVersionTag([])).toBeNull();
    expect(latestVersionTag(['spike', 'v1'])).toBeNull();
  });
});

describe('nextVersion', () => {
  const v = { major: 1, minor: 4, patch: 2 };

  it('sem tag anterior a primeira versão é 1.0.0', () => {
    expect(nextVersion(null, ['feat(#1): x', 'fix(#2): y'])).toBe('1.0.0');
  });

  it('aplica só o maior salto entre os commits desde a tag', () => {
    expect(nextVersion(v, ['docs(#1): a', 'fix(#2): b'])).toBe('1.4.3');
    expect(nextVersion(v, ['fix(#2): b', 'feat(#3): c', 'docs(#4): d'])).toBe('1.5.0');
    expect(nextVersion(v, ['feat(#3): c', 'refactor(#5)!: e'])).toBe('2.0.0');
  });

  it('sem commits desde a tag repete a versão dela (reexecução no commit marcado)', () => {
    expect(nextVersion(v, [])).toBe('1.4.2');
  });
});

describe('resolveVersion num repositório git real', () => {
  let dir: string;
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (message: string) => git(['commit', '--allow-empty', '-q', '-m', message]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'next-version-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'ci@example.com']);
    git(['config', 'user.name', 'CI']);
    git(['config', 'commit.gpgsign', 'false']);
    git(['config', 'tag.gpgsign', 'false']);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('sem tag nenhuma devolve 1.0.0', () => {
    commit('feat(#1): início');
    expect(resolveVersion(git)).toBe('1.0.0');
  });

  it('usa os commits desde a última tag alcançável, inclusive corpo com BREAKING CHANGE', () => {
    commit('feat(#1): início');
    git(['tag', '-a', 'v1.0.0', '-m', 'v1.0.0']);
    commit('fix(#2): corrige');
    expect(resolveVersion(git)).toBe('1.0.1');
    commit('feat(#3): recurso');
    expect(resolveVersion(git)).toBe('1.1.0');
    commit('chore(#4): ajusta\n\nBREAKING CHANGE: remove a rota antiga');
    expect(resolveVersion(git)).toBe('2.0.0');
  });

  it('ignora tag de outra branch que não está no histórico do commit', () => {
    commit('feat(#1): início');
    git(['tag', '-a', 'v1.0.0', '-m', 'v1.0.0']);
    git(['checkout', '-q', '-b', 'outra']);
    commit('feat(#2): fora da main');
    git(['tag', '-a', 'v1.1.0', '-m', 'v1.1.0']);
    git(['checkout', '-q', 'main']);
    commit('fix(#3): na main');
    expect(resolveVersion(git)).toBe('1.0.1');
  });

  it('no commit que já tem a tag devolve a mesma versão', () => {
    commit('feat(#1): início');
    git(['tag', '-a', 'v1.0.0', '-m', 'v1.0.0']);
    commit('feat(#2): recurso');
    git(['tag', '-a', 'v1.1.0', '-m', 'v1.1.0']);
    expect(resolveVersion(git)).toBe('1.1.0');
  });
});
