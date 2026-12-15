// Na #96 o produto visível virou javi-chat, mas os identificadores internos
// continuam ai-chat. Trocar o codebase apagaria e recriaria as Functions, e
// trocar o projeto publicaria em outro lugar: este teste trava os dois lados.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function json(path: string): unknown {
  return JSON.parse(readFileSync(`${ROOT}${path}`, 'utf8'));
}

describe('README', () => {
  it('apresenta o produto como javi-chat', () => {
    expect(readFileSync(`${ROOT}README.md`, 'utf8').split('\n')[0]).toBe('# javi-chat');
  });
});

describe('site público do Hosting', () => {
  it('publica no site javi-chat', () => {
    expect(json('firebase.json')).toMatchObject({ hosting: { site: 'javi-chat' } });
  });
});

describe('identificadores internos que não mudam com o nome do produto', () => {
  it('o projeto Firebase é o aichat-a7bbe', () => {
    expect(json('.firebaserc')).toEqual({ projects: { default: 'aichat-a7bbe' } });
  });

  it('o codebase das Functions é ai-chat', () => {
    const { functions } = json('firebase.json') as { functions: { codebase: string }[] };
    expect(functions.map((entry) => entry.codebase)).toEqual(['ai-chat']);
  });

  it.each([
    ['package.json', 'ai-chat'],
    ['web/package.json', 'web'],
    ['functions/package.json', 'functions'],
    ['shared/package.json', '@ai-chat/shared'],
  ])('%s mantém o nome npm %s', (path, name) => {
    expect(json(path)).toMatchObject({ name });
  });
});
