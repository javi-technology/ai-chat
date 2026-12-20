// Versão semântica do pipeline CI/CD (#66), calculada a partir da última tag
// `vX.Y.Z` alcançável pelo commit e dos commits desde ela (formato
// `tipo(#N): descrição`). Usado por functions/scripts/next-version.ts.

export type Bump = 'major' | 'minor' | 'patch';

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** Versão inicial quando o repositório ainda não tem tag de versão. */
const FIRST_VERSION = '1.0.0';

/**
 * Tipos de commit do padrão `tipo(#N): descrição` (AGENTS.md). O cálculo de
 * versão só distingue `feat`; a validação do título do PR (`pr-title.ts`)
 * aceita só estes.
 */
export const COMMIT_TYPES = ['feat', 'fix', 'test', 'refactor', 'chore', 'docs', 'style'] as const;

/** Marca de breaking change logo antes dos dois-pontos do cabeçalho. */
export const BREAKING_MARK = '!';

const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const HEADER = /^(\w+)(\([^)]*\))?(!)?:/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

/** Salto de um commit: `!` ou BREAKING CHANGE → major; `feat` → minor; o resto → patch. */
export function bumpFor(message: string): Bump {
  const [header = '', ...body] = message.split('\n');
  const match = HEADER.exec(header);
  if (match?.[3] === BREAKING_MARK || BREAKING_FOOTER.test(body.join('\n'))) return 'major';
  return match?.[1] === 'feat' ? 'minor' : 'patch';
}

/** Maior tag `vX.Y.Z` (ordem numérica); outras tags são ignoradas. */
export function latestVersionTag(tags: string[]): Version | null {
  let latest: Version | null = null;
  for (const tag of tags) {
    const match = TAG.exec(tag.trim());
    if (!match) continue;
    const version = { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
    if (latest === null || compare(version, latest) > 0) latest = version;
  }
  return latest;
}

/** Próxima versão `X.Y.Z`: um salto só, o maior entre os commits desde a tag. */
export function nextVersion(previous: Version | null, messages: string[]): string {
  if (previous === null) return FIRST_VERSION;
  const { major, minor, patch } = previous;
  const bumps = new Set(messages.map(bumpFor));
  if (bumps.has('major')) return format({ major: major + 1, minor: 0, patch: 0 });
  if (bumps.has('minor')) return format({ major, minor: minor + 1, patch: 0 });
  if (bumps.has('patch')) return format({ major, minor, patch: patch + 1 });
  return format(previous);
}

/** Calcula a versão do HEAD com o `git` informado (o repositório precisa ter histórico e tags). */
export function resolveVersion(git: (args: string[]) => string): string {
  const tags = git(['tag', '--merged', 'HEAD', '--list', 'v*']).split('\n');
  const previous = latestVersionTag(tags);
  if (previous === null) return FIRST_VERSION;
  const tag = `v${format(previous)}`;
  const messages = git(['log', '--format=%B%x00', `${tag}..HEAD`])
    .split('\0')
    .map((message) => message.trim())
    .filter((message) => message.length > 0);
  return nextVersion(previous, messages);
}

function format({ major, minor, patch }: Version): string {
  return [major, minor, patch].join('.');
}

function compare(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}
