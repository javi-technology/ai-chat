import { TestBed } from '@angular/core/testing';
import { query, required } from '../../../../testing/dom';
import { MAX_BLOCK_DEPTH, MAX_INLINE_DEPTH } from './markdown';
import { nestedEm, nestedList } from '../../../../testing/markdown';
import { MarkdownView } from './markdown-view';

/** Maior número de `selector` encaixados uns nos outros. */
function nesting(root: HTMLElement, selector: string): number {
  let deepest = 0;
  for (const element of Array.from(root.querySelectorAll(selector))) {
    let count = 0;
    for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
      if (node.matches(selector)) count++;
    }
    deepest = Math.max(deepest, count);
  }
  return deepest;
}

async function render(text: string) {
  const fixture = TestBed.createComponent(MarkdownView);
  fixture.componentRef.setInput('text', text);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const setText = async (next: string) => {
    fixture.componentRef.setInput('text', next);
    await fixture.whenStable();
  };
  return { root, setText };
}

/** Elementos e atributos que nunca podem nascer do texto do modelo. */
function dangerousNodes(root: HTMLElement): string[] {
  const found: string[] = [];
  for (const element of Array.from(root.querySelectorAll('*'))) {
    const tag = element.tagName.toLowerCase();
    if (['script', 'img', 'iframe', 'object', 'embed', 'svg', 'style', 'form'].includes(tag)) {
      found.push(tag);
    }
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.name.startsWith('on') || attribute.name === 'style') {
        found.push(`${tag}[${attribute.name}]`);
      }
      if (['href', 'src', 'action', 'formaction'].includes(attribute.name)) {
        if (!/^(https?:|mailto:)/i.test(attribute.value)) {
          found.push(`${tag}[${attribute.name}=${attribute.value}]`);
        }
      }
    }
  }
  return found;
}

describe('MarkdownView', () => {
  it('texto simples vira parágrafo', async () => {
    const { root } = await render('Olá');
    expect(query(root, 'p').textContent).toBe('Olá');
    expect(root.textContent).toBe('Olá');
  });

  it('título vira h2 em diante, logo abaixo do h1 da página, com escala visual contida', async () => {
    const { root } = await render('# Grande\n\n### Menor');
    const headings = Array.from(root.querySelectorAll('h2, h3'));
    expect(headings.map((h) => [h.tagName, h.textContent])).toEqual([
      ['H2', 'Grande'],
      ['H3', 'Menor'],
    ]);
    expect(root.querySelector('h1')).toBeNull();
    expect(headings[0]?.className).toContain('text-xl');
    expect(headings[1]?.className).toContain('text-base');
  });

  it('negrito, itálico e código inline', async () => {
    const { root } = await render('um **forte** e *leve* com `npm test`');
    expect(query(root, 'strong').textContent).toBe('forte');
    expect(query(root, 'em').textContent).toBe('leve');
    expect(query(root, 'code').textContent).toBe('npm test');
    expect(query(root, 'p').textContent).toBe('um forte e leve com npm test');
  });

  it('quebra de linha simples vira <br>', async () => {
    const { root } = await render('um\ndois');
    expect(root.querySelectorAll('p br')).toHaveLength(1);
  });

  it('listas com - e numeradas, aninhadas', async () => {
    const { root } = await render('- a\n  1. b\n  2. c\n- d\n\n3. x\n4. y');
    const outer = query(root, ':scope > div > ul');
    expect(Array.from(outer.children).map((li) => li.tagName)).toEqual(['LI', 'LI']);
    const nested = query(outer, 'li > ol');
    expect(Array.from(nested.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'b',
      'c',
    ]);
    const numbered = query(root, ':scope > div > ol');
    expect(numbered.getAttribute('start')).toBe('3');
    expect(numbered.className).toContain('list-decimal');
    expect(outer.className).toContain('list-disc');
  });

  it('bloco de código rola na horizontal dentro dele e é alcançável pelo teclado', async () => {
    const { root } = await render('```ts\nconst muitoLongo = 1;\n```');
    const pre = query(root, 'pre');
    expect(pre.className).toContain('overflow-x-auto');
    expect(pre.getAttribute('tabindex')).toBe('0');
    expect(query(pre, 'code').textContent).toBe('const muitoLongo = 1;');
  });

  it('o bloco de código focável tem nome: a linguagem, ou um rótulo genérico', async () => {
    const withLang = await render('```ts\nconst a = 1;\n```');
    const pre = query(withLang.root, 'pre');
    expect(pre.getAttribute('role')).toBe('group');
    expect(pre.getAttribute('aria-label')).toBe('Bloco de código ts');

    await withLang.setText('```\nsem linguagem\n```');
    expect(query(withLang.root, 'pre').getAttribute('aria-label')).toBe('Bloco de código');
  });

  it('itens de lista podem encolher (o bloco de código rola dentro do item)', async () => {
    const { root } = await render('- a\n- b\n\n1. c');
    const items = Array.from(root.querySelectorAll('li'));
    expect(items).toHaveLength(3);
    for (const item of items) expect(item.className).toContain('min-w-0');
  });

  it('link http vira <a> em nova aba, sem repassar a origem', async () => {
    const { root } = await render('[docs](https://exemplo.com)');
    const link = query(root, 'a');
    expect(link.getAttribute('href')).toBe('https://exemplo.com');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(link.textContent).toBe('docs');
  });

  it('link dentro de link não gera <a> aninhado', async () => {
    const { root } = await render('[a <https://b.com>](https://a.com)');
    expect(root.querySelector('a a')).toBeNull();
    expect(root.querySelectorAll('a')).toHaveLength(1);
    expect(query(root, 'a').textContent).toBe('a https://b.com');
  });

  it('bloco sem suporte aparece literal', async () => {
    const { root } = await render('> citação');
    expect(root.textContent).toBe('> citação');
    expect(root.querySelector('blockquote')).toBeNull();
  });

  it('texto vazio não renderiza nada', async () => {
    const { root } = await render('');
    expect(root.querySelector('p, pre, ul, ol')).toBeNull();
  });

  describe('payloads de XSS não geram elementos nem atributos perigosos', () => {
    it.each([
      '<script>alert(1)</script>',
      'texto <script>alert(1)</script> no meio',
      '<img src=x onerror=alert(1)>',
      'a <img src=x onerror="alert(1)"> b',
      '<div onclick="alert(1)">clique</div>',
      '<a href="javascript:alert(1)">x</a>',
      '[clique](javascript:alert(1))',
      '[clique](JAVASCRIPT:alert(1))',
      '[clique](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
      '[clique](vbscript:msgbox(1))',
      '<javascript:alert(1)>',
      '![x](javascript:alert(1))',
      '![x" onerror="alert(1)](https://x.com/a.png)',
      '<iframe src="https://evil.com"></iframe>',
      '<svg onload=alert(1)>',
      '<style>body{display:none}</style>',
      '**<img src=x onerror=alert(1)>**',
      '- <b onmouseover=alert(1)>item</b>',
      '# <script>alert(1)</script>',
      '`<script>` e ```\n<script>alert(1)</script>\n```',
    ])('%s', async (payload) => {
      const { root } = await render(payload);
      expect(dangerousNodes(root)).toEqual([]);
    });

    it('o HTML aparece como texto, para o usuário ver o que veio', async () => {
      const { root } = await render('<img src=x onerror=alert(1)>');
      expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
    });
  });

  describe('profundidade', () => {
    it('200 níveis de lista renderizam sem estouro, até o teto', async () => {
      const { root } = await render(nestedList(200));
      expect(nesting(root, 'ul')).toBe(MAX_BLOCK_DEPTH);
      expect(root.textContent).toContain('n199');
    });

    it('300 níveis de itálico renderizam sem estouro, até o teto', async () => {
      const { root } = await render(nestedEm(300));
      expect(nesting(root, 'em, strong')).toBe(MAX_INLINE_DEPTH);
      expect(root.textContent).toContain('x');
    });
  });

  describe('streaming', () => {
    it('texto crescendo em pedaços mantém o mesmo parágrafo e completa a marcação', async () => {
      const { root, setText } = await render('Isto é **impor');
      const paragraph = query(root, 'p');
      expect(paragraph.textContent).toBe('Isto é **impor');

      await setText('Isto é **importante**');
      expect(query(root, 'p')).toBe(paragraph);
      expect(query(root, 'strong').textContent).toBe('importante');
    });

    it('bloco de código aberto já aparece como bloco e o mesmo <pre> cresce até fechar', async () => {
      const { root, setText } = await render('Veja:\n\n```js\nconst a');
      const pre = query(root, 'pre');
      expect(pre.textContent).toBe('const a');

      await setText('Veja:\n\n```js\nconst a = 1;\nconst b');
      expect(query(root, 'pre')).toBe(pre);
      expect(pre.textContent).toBe('const a = 1;\nconst b');

      await setText('Veja:\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\nPronto.');
      expect(query(root, 'pre')).toBe(pre);
      expect(required(root.querySelectorAll('p')[1]).textContent).toBe('Pronto.');
    });

    it('título mais raso chegando depois não recria nem muda o título já mostrado', async () => {
      const { root, setText } = await render('### A');
      const first = query(root, 'h2');

      await setText('### A\n\n## B');
      const headings = Array.from(root.querySelectorAll('h2, h3, h4, h5, h6'));
      expect(headings.map((h) => h.tagName)).toEqual(['H2', 'H2']);
      expect(headings[0]).toBe(first);
    });

    it('lista crescendo item a item mantém os itens já mostrados', async () => {
      const { root, setText } = await render('- um');
      const first = query(root, 'li');
      await setText('- um\n- dois');
      expect(query(root, 'li')).toBe(first);
      expect(root.querySelectorAll('li')).toHaveLength(2);
    });
  });
});
