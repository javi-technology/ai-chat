import { Lexer, type Token, type Tokens } from 'marked';

/**
 * Árvore controlada do Markdown das respostas do assistente.
 *
 * O `marked` só tokeniza; quem decide o que vira elemento é esta conversão.
 * Ela conhece apenas os nós abaixo: HTML embutido, marcação sem suporte e
 * qualquer tipo desconhecido viram texto literal, que o template interpola.
 * Nenhum HTML vindo do modelo chega ao DOM.
 */
export type MarkdownInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: MarkdownInline[] }
  | { kind: 'em'; children: MarkdownInline[] }
  | { kind: 'code'; text: string }
  | { kind: 'break' }
  | { kind: 'link'; href: string; children: MarkdownInline[] };

export type MarkdownBlock =
  | { kind: 'heading'; depth: number; level: number; children: MarkdownInline[] }
  | { kind: 'paragraph'; children: MarkdownInline[] }
  /** Texto de item de lista compacta: sem margem de parágrafo. */
  | { kind: 'inline'; children: MarkdownInline[] }
  | { kind: 'codeBlock'; lang: string | null; text: string }
  | { kind: 'list'; ordered: boolean; start: number | null; items: MarkdownBlock[][] }
  /** Bloco sem suporte (HTML, citação, tabela…), mostrado como o original. */
  | { kind: 'rawBlock'; text: string };

/** Protocolos que podem virar link; o resto (javascript:, data:…) vira texto. */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Os títulos da página vão até o h2; os da mensagem começam no h3. */
const FIRST_LEVEL = 3;
const LAST_LEVEL = 6;

export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const tokens = new Lexer({ gfm: true, breaks: true }).lex(markdown);
  const levelOf = headingLevels(tokens);
  return blocks(tokens, levelOf);
}

/**
 * Nível semântico de cada profundidade de título: as profundidades usadas, em
 * ordem, ocupam h3, h4… sem pular nível (limitado ao h6).
 */
function headingLevels(tokens: Token[]): (depth: number) => number {
  const depths = new Set<number>();
  const visit = (list: Token[]): void => {
    for (const token of list) {
      if (token.type === 'heading') depths.add((token as Tokens.Heading).depth);
      if (token.type === 'list') {
        for (const item of (token as Tokens.List).items) visit(item.tokens);
      }
    }
  };
  visit(tokens);
  const sorted = [...depths].sort((a, b) => a - b);
  return (depth) => Math.min(FIRST_LEVEL + sorted.indexOf(depth), LAST_LEVEL);
}

function blocks(tokens: Token[], levelOf: (depth: number) => number): MarkdownBlock[] {
  const result: MarkdownBlock[] = [];
  for (const token of tokens) {
    const block = toBlock(token, levelOf);
    if (block) result.push(block);
  }
  return result;
}

function toBlock(token: Token, levelOf: (depth: number) => number): MarkdownBlock | null {
  switch (token.type) {
    case 'space':
      return null;
    case 'heading': {
      const heading = token as Tokens.Heading;
      return {
        kind: 'heading',
        depth: heading.depth,
        level: levelOf(heading.depth),
        children: inlines(heading.tokens),
      };
    }
    case 'paragraph':
      return { kind: 'paragraph', children: inlines((token as Tokens.Paragraph).tokens) };
    case 'text': {
      const text = token as Tokens.Text;
      return { kind: 'paragraph', children: text.tokens ? inlines(text.tokens) : plain(text.text) };
    }
    case 'code': {
      const code = token as Tokens.Code;
      return { kind: 'codeBlock', lang: code.lang?.trim() || null, text: code.text };
    }
    case 'list': {
      const list = token as Tokens.List;
      return {
        kind: 'list',
        ordered: list.ordered,
        start: list.ordered && typeof list.start === 'number' ? list.start : null,
        items: list.items.map((item) => listItem(item, levelOf)),
      };
    }
    default:
      return { kind: 'rawBlock', text: token.raw.replace(/\n+$/, '') };
  }
}

function listItem(item: Tokens.ListItem, levelOf: (depth: number) => number): MarkdownBlock[] {
  return item.tokens.flatMap((token): MarkdownBlock[] => {
    if (token.type === 'text') {
      const text = token as Tokens.Text;
      return [{ kind: 'inline', children: text.tokens ? inlines(text.tokens) : plain(text.text) }];
    }
    const block = toBlock(token, levelOf);
    return block ? [block] : [];
  });
}

function plain(text: string): MarkdownInline[] {
  return [{ kind: 'text', text }];
}

function inlines(tokens: Token[]): MarkdownInline[] {
  return tokens.flatMap(toInline);
}

function toInline(token: Token): MarkdownInline[] {
  switch (token.type) {
    case 'text': {
      const text = token as Tokens.Text;
      return text.tokens ? inlines(text.tokens) : plain(text.text);
    }
    case 'escape':
      return plain((token as Tokens.Escape).text);
    case 'strong':
      return [{ kind: 'strong', children: inlines((token as Tokens.Strong).tokens) }];
    case 'em':
      return [{ kind: 'em', children: inlines((token as Tokens.Em).tokens) }];
    case 'codespan':
      return [{ kind: 'code', text: (token as Tokens.Codespan).text }];
    case 'br':
      return [{ kind: 'break' }];
    case 'link': {
      const link = token as Tokens.Link;
      if (!isSafeHref(link.href)) return plain(link.raw);
      return [{ kind: 'link', href: link.href, children: inlines(link.tokens) }];
    }
    case 'image':
      return plain((token as Tokens.Image).text);
    default:
      return plain(token.raw);
  }
}

function isSafeHref(href: string): boolean {
  try {
    return SAFE_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
}
