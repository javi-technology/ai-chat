import {
  MAX_BLOCK_DEPTH,
  MAX_INLINE_DEPTH,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
} from './markdown';
import { nestedEm, nestedList } from '../../../../testing/markdown';

function listDepth(blocks: MarkdownBlock[]): number {
  return Math.max(
    0,
    ...blocks.map((block) =>
      block.kind === 'list' ? 1 + Math.max(0, ...block.items.map(listDepth)) : 0,
    ),
  );
}

function inlineDepth(nodes: MarkdownInline[]): number {
  return Math.max(
    0,
    ...nodes.map((node) => ('children' in node ? 1 + inlineDepth(node.children) : 0)),
  );
}

describe('parseMarkdown', () => {
  it('texto simples vira um parágrafo com o texto literal', () => {
    expect(parseMarkdown('Olá, mundo')).toEqual([
      { kind: 'paragraph', children: [{ kind: 'text', text: 'Olá, mundo' }] },
    ]);
  });

  it('texto vazio não gera bloco', () => {
    expect(parseMarkdown('')).toEqual([]);
  });

  it('quebra de linha simples vira quebra, não junta as linhas', () => {
    expect(parseMarkdown('um\ndois')).toEqual([
      {
        kind: 'paragraph',
        children: [{ kind: 'text', text: 'um' }, { kind: 'break' }, { kind: 'text', text: 'dois' }],
      },
    ]);
  });

  it('negrito, itálico e código inline', () => {
    expect(parseMarkdown('**a** *b* `c<d>`')).toEqual([
      {
        kind: 'paragraph',
        children: [
          { kind: 'strong', children: [{ kind: 'text', text: 'a' }] },
          { kind: 'text', text: ' ' },
          { kind: 'em', children: [{ kind: 'text', text: 'b' }] },
          { kind: 'text', text: ' ' },
          { kind: 'code', text: 'c<d>' },
        ],
      },
    ]);
  });

  it('caractere escapado aparece como texto', () => {
    expect(parseMarkdown('\\*x\\*')).toEqual([
      {
        kind: 'paragraph',
        children: [
          { kind: 'text', text: '*' },
          { kind: 'text', text: 'x' },
          { kind: 'text', text: '*' },
        ],
      },
    ]);
  });

  describe('títulos', () => {
    it('guardam a profundidade do Markdown e um nível semântico a partir do h2', () => {
      expect(parseMarkdown('### Passos')).toEqual([
        { kind: 'heading', depth: 3, level: 2, children: [{ kind: 'text', text: 'Passos' }] },
      ]);
    });

    it('os níveis seguem a ordem das profundidades usadas, sem pular nível', () => {
      const levels = parseMarkdown('# A\n\n### B\n\n###### C\n\n### D').map((block) =>
        block.kind === 'heading' ? [block.depth, block.level] : null,
      );
      expect(levels).toEqual([
        [1, 2],
        [3, 3],
        [6, 4],
        [3, 3],
      ]);
    });

    const levelsOf = (markdown: string) =>
      parseMarkdown(markdown).flatMap((block) => (block.kind === 'heading' ? [block.level] : []));

    it('título mais raso depois do primeiro não passa para cima do h2', () => {
      expect(levelsOf('### A\n\n## B')).toEqual([2, 2]);
    });

    it('título mais raso volta ao nível que a sua profundidade já tinha', () => {
      expect(levelsOf('## A\n\n### B\n\n#### C\n\n### D\n\n## E')).toEqual([2, 3, 4, 3, 2]);
    });

    it('um título novo nunca muda o nível dos anteriores (streaming)', () => {
      const markdown = '### A\n\n## B\n\n#### C\n\n# D\n\n###### E\n\n## F';
      const full = levelsOf(markdown);
      const parts = markdown.split('\n\n');
      for (let size = 1; size <= parts.length; size++) {
        expect(levelsOf(parts.slice(0, size).join('\n\n'))).toEqual(full.slice(0, size));
      }
    });

    it('o nível semântico nunca passa do h6', () => {
      const levels = parseMarkdown('# 1\n## 2\n### 3\n#### 4\n##### 5\n###### 6').map((block) =>
        block.kind === 'heading' ? block.level : null,
      );
      expect(levels).toEqual([2, 3, 4, 5, 6, 6]);
    });
  });

  describe('listas', () => {
    it('lista com - e lista numerada (com início)', () => {
      expect(parseMarkdown('- a\n- b')).toEqual([
        {
          kind: 'list',
          ordered: false,
          start: null,
          items: [
            [{ kind: 'inline', children: [{ kind: 'text', text: 'a' }] }],
            [{ kind: 'inline', children: [{ kind: 'text', text: 'b' }] }],
          ],
        },
      ]);
      expect(parseMarkdown('3. x\n4. y')).toMatchObject([
        { kind: 'list', ordered: true, start: 3 },
      ]);
    });

    it('lista de tarefas mantém a marcação na mesma linha do texto', () => {
      expect(parseMarkdown('- [x] feita\n- [ ] aberta')).toEqual([
        {
          kind: 'list',
          ordered: false,
          start: null,
          items: [
            [
              {
                kind: 'inline',
                children: [
                  { kind: 'text', text: '[x] ' },
                  { kind: 'text', text: 'feita' },
                ],
              },
            ],
            [
              {
                kind: 'inline',
                children: [
                  { kind: 'text', text: '[ ] ' },
                  { kind: 'text', text: 'aberta' },
                ],
              },
            ],
          ],
        },
      ]);
    });

    it('lista de tarefas espaçada também mantém a marcação no parágrafo do item', () => {
      const [list] = parseMarkdown('- [x] feita\n\n- [ ] aberta');
      if (list?.kind !== 'list') throw new Error('esperava lista');
      expect(list.items[0]).toEqual([
        {
          kind: 'paragraph',
          children: [
            { kind: 'text', text: '[x] ' },
            { kind: 'text', text: 'feita' },
          ],
        },
      ]);
    });

    it('lista aninhada fica dentro do item', () => {
      expect(parseMarkdown('1. a\n   - b')).toEqual([
        {
          kind: 'list',
          ordered: true,
          start: 1,
          items: [
            [
              { kind: 'inline', children: [{ kind: 'text', text: 'a' }] },
              {
                kind: 'list',
                ordered: false,
                start: null,
                items: [[{ kind: 'inline', children: [{ kind: 'text', text: 'b' }] }]],
              },
            ],
          ],
        },
      ]);
    });
  });

  describe('blocos de código', () => {
    it('guardam o texto e a linguagem', () => {
      expect(parseMarkdown('```ts\nconst a = 1;\n```')).toEqual([
        { kind: 'codeBlock', lang: 'ts', text: 'const a = 1;' },
      ]);
    });

    it('sem linguagem, lang fica nulo', () => {
      expect(parseMarkdown('```\nx\n```')).toEqual([{ kind: 'codeBlock', lang: null, text: 'x' }]);
    });

    it('bloco ainda aberto (streaming) já é bloco de código', () => {
      expect(parseMarkdown('Veja:\n\n```py\nprint(1)\n')).toEqual([
        { kind: 'paragraph', children: [{ kind: 'text', text: 'Veja:' }] },
        { kind: 'codeBlock', lang: 'py', text: 'print(1)' },
      ]);
    });
  });

  describe('links e imagens', () => {
    it.each(['https://exemplo.com/a?b=1', 'http://exemplo.com', 'mailto:a@b.com'])(
      'link %s é mantido',
      (href) => {
        expect(parseMarkdown(`[site](${href})`)).toEqual([
          {
            kind: 'paragraph',
            children: [{ kind: 'link', href, children: [{ kind: 'text', text: 'site' }] }],
          },
        ]);
      },
    );

    it('link automático também vira link', () => {
      expect(parseMarkdown('veja https://a.com')).toEqual([
        {
          kind: 'paragraph',
          children: [
            { kind: 'text', text: 'veja ' },
            {
              kind: 'link',
              href: 'https://a.com',
              children: [{ kind: 'text', text: 'https://a.com' }],
            },
          ],
        },
      ]);
    });

    it.each([
      '[x](javascript:alert(1))',
      '[x](JavaScript:alert(1))',
      '[x](data:text/html;base64,PHNjcmlwdD4=)',
      '[x](vbscript:msgbox(1))',
      '[x](/relativo)',
      '[x](//evil.com)',
      '[x](file:///etc/passwd)',
    ])('link perigoso ou sem protocolo permitido vira texto: %s', (markdown) => {
      expect(parseMarkdown(markdown)).toEqual([
        { kind: 'paragraph', children: [{ kind: 'text', text: markdown }] },
      ]);
    });

    it('link dentro de link vira texto do link de fora', () => {
      expect(parseMarkdown('[a <https://b.com>](https://a.com)')).toEqual([
        {
          kind: 'paragraph',
          children: [
            {
              kind: 'link',
              href: 'https://a.com',
              children: [
                { kind: 'text', text: 'a ' },
                { kind: 'text', text: 'https://b.com' },
              ],
            },
          ],
        },
      ]);
    });

    it.each([
      ['entidade decimal', '[x](&#106;avascript:alert(1))'],
      ['entidade hexadecimal', '[x](&#x6a;avascript:alert(1))'],
      ['tab codificado', '[x](java&#x09;script:alert(1))'],
      ['tab cru', '[x](<java\tscript:alert(1)>)'],
      ['espaços na frente', '[x](   javascript:alert(1))'],
      ['link automático', '<javascript:alert(1)>'],
      ['link por referência', '[x][1]\n\n[1]: javascript:alert(1)'],
      ['caractere de controle', '[x](<https://a.com/\u0001b>)'],
      ['DEL', '[x](https://a.com/\u007fb)'],
    ])('vetor de link perigoso (%s) nunca vira link', (_name, markdown) => {
      expect(JSON.stringify(parseMarkdown(markdown))).not.toContain('"kind":"link"');
    });

    it('definição de link por referência não aparece como texto', () => {
      expect(parseMarkdown('[site][1]\n\n[1]: https://a.com')).toEqual([
        {
          kind: 'paragraph',
          children: [
            { kind: 'link', href: 'https://a.com', children: [{ kind: 'text', text: 'site' }] },
          ],
        },
      ]);
    });

    it('imagem não carrega: mostra só o texto alternativo', () => {
      expect(parseMarkdown('![um gato](https://x.com/g.png)')).toEqual([
        { kind: 'paragraph', children: [{ kind: 'text', text: 'um gato' }] },
      ]);
    });
  });

  describe('HTML e tipos desconhecidos viram texto literal', () => {
    it('bloco HTML', () => {
      expect(parseMarkdown('<script>alert(1)</script>')).toEqual([
        { kind: 'rawBlock', text: '<script>alert(1)</script>' },
      ]);
    });

    it('HTML inline', () => {
      expect(parseMarkdown('a <img src=x onerror=alert(1)> b')).toEqual([
        {
          kind: 'paragraph',
          children: [
            { kind: 'text', text: 'a ' },
            { kind: 'text', text: '<img src=x onerror=alert(1)>' },
            { kind: 'text', text: ' b' },
          ],
        },
      ]);
    });

    it('bloco sem suporte (citação, tabela, linha) mantém o texto original', () => {
      expect(parseMarkdown('> citação')).toEqual([{ kind: 'rawBlock', text: '> citação' }]);
      expect(parseMarkdown('---')).toEqual([{ kind: 'rawBlock', text: '---' }]);
    });

    it('marcação inline sem suporte (tachado) mantém o texto original', () => {
      expect(parseMarkdown('~~velho~~')).toEqual([
        { kind: 'paragraph', children: [{ kind: 'text', text: '~~velho~~' }] },
      ]);
    });
  });

  it('negrito ainda aberto (streaming) aparece literal até fechar', () => {
    expect(parseMarkdown('**quase')).toEqual([
      { kind: 'paragraph', children: [{ kind: 'text', text: '**quase' }] },
    ]);
  });

  describe('profundidade', () => {
    it('200 níveis de lista param no teto e o resto vira texto literal', () => {
      const blocks = parseMarkdown(nestedList(200));
      expect(listDepth(blocks)).toBe(MAX_BLOCK_DEPTH);
      const json = JSON.stringify(blocks);
      expect(json).toContain('"kind":"rawBlock","text":"- n8');
      expect(json).toContain('n199');
      expect(json).not.toMatch(/n199\\n"/);
    });

    it('300 níveis de itálico param no teto e o resto vira texto literal', () => {
      const [paragraph] = parseMarkdown(nestedEm(300));
      if (paragraph?.kind !== 'paragraph') throw new Error('esperava parágrafo');
      expect(inlineDepth(paragraph.children)).toBe(MAX_INLINE_DEPTH);
      expect(JSON.stringify(paragraph)).toContain('x');
    });
  });
});
