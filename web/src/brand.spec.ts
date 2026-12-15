/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';

// O nome do produto para o usuário é exatamente `javi-chat` (#96). Varre os
// templates e as strings do app; `ai-chat` só sobra onde é identificador
// interno: o pacote `@ai-chat/shared`, a chave do localStorage e o id do
// projeto Firebase.
const INTERNAL = ['@ai-chat/', 'ai-chat.terms-accepted.', 'aichat-a7bbe'];

function withoutComments(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

function visibleText(path: string): string {
  const source = withoutComments(readFileSync(`src/${path}`, 'utf8'));
  return INTERNAL.reduce((text, internal) => text.replaceAll(internal, ''), source);
}

/** Toda menção ao nome atual ou ao antigo, em qualquer grafia. */
function productNames(text: string): string[] {
  return text.match(/\b(?:javi|ai)[\s_-]?chat\b/gi) ?? [];
}

const sources = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(
  (path) => /\.(html|ts)$/.test(path) && !/\.spec\.ts$|^testing\//.test(path),
);

describe('nome do produto', () => {
  it('reconhece o nome antigo e as variações de grafia', () => {
    expect(productNames('ai-chat AI Chat Javi Chat javichat javi-chat')).toHaveLength(5);
  });

  it('é exatamente javi-chat em todo texto do app', () => {
    const found = sources.flatMap((path) =>
      productNames(visibleText(path)).map((name) => `${path}: ${name}`),
    );

    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((entry) => !entry.endsWith(': javi-chat'))).toEqual([]);
  });
});
