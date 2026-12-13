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

/** Tetos de aninhamento: blocos (listas) e trechos (negrito, itálico, link). */
export const MAX_BLOCK_DEPTH = 8;
export const MAX_INLINE_DEPTH = 8;

/** O h1 da página é o título da conversa; os da mensagem começam no h2 (#73). */
const FIRST_LEVEL = 2;
const LAST_LEVEL = 6;

export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const tokens = new Lexer({ gfm: true, breaks: true }).lex(markdown);
  return blocks(tokens, headingLevels(), 0);
}

/**
 * Nível semântico dos títulos, calculado na ordem em que aparecem: o primeiro
 * é h2; um mais profundo desce no máximo um nível (até o h6); um mais raso
 * volta ao nível que a sua profundidade já tinha, ou ao h2. Um título novo
 * nunca muda os anteriores, então o streaming não recria tags já mostradas.
 */
function headingLevels(): LevelOf {
  const open: { depth: number; level: number }[] = [];
  return (depth) => {
    while ((open.at(-1)?.depth ?? 0) > depth) open.pop();
    const parent = open.at(-1);
    if (parent?.depth === depth) return parent.level;
    const level = parent ? Math.min(parent.level + 1, LAST_LEVEL) : FIRST_LEVEL;
    open.push({ depth, level });
    return level;
  };
}

type LevelOf = (depth: number) => number;

/** `depth`: quantos blocos (itens de lista) envolvem estes tokens. */
function blocks(tokens: Token[], levelOf: LevelOf, depth: number): MarkdownBlock[] {
  const result: MarkdownBlock[] = [];
  for (const token of tokens) {
    const block = toBlock(token, levelOf, depth);
    if (block) result.push(block);
  }
  return result;
}

function toBlock(token: Token, levelOf: LevelOf, depth: number): MarkdownBlock | null {
  switch (token.type) {
    // Definição de referência (`[1]: url`): já está no link que a usa.
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const heading = token as Tokens.Heading;
      return {
        kind: 'heading',
        depth: heading.depth,
        level: levelOf(heading.depth),
        children: inlines(heading.tokens, 0),
      };
    }
    case 'paragraph':
      return { kind: 'paragraph', children: inlines((token as Tokens.Paragraph).tokens, 0) };
    case 'text':
      return { kind: 'paragraph', children: textInlines(token as Tokens.Text) };
    case 'code': {
      const code = token as Tokens.Code;
      return { kind: 'codeBlock', lang: code.lang?.trim() || null, text: code.text };
    }
    case 'list': {
      if (depth >= MAX_BLOCK_DEPTH) return rawBlock(token);
      const list = token as Tokens.List;
      return {
        kind: 'list',
        ordered: list.ordered,
        start: list.ordered && typeof list.start === 'number' ? list.start : null,
        items: list.items.map((item) => listItem(item, levelOf, depth + 1)),
      };
    }
    default:
      return rawBlock(token);
  }
}

/** Bloco sem suporte, ou além do teto: o original, sem a quebra final. */
function rawBlock(token: Token): MarkdownBlock {
  return { kind: 'rawBlock', text: token.raw.replace(/\n+$/, '') };
}

function listItem(item: Tokens.ListItem, levelOf: LevelOf, depth: number): MarkdownBlock[] {
  const result: MarkdownBlock[] = [];
  // Caixa da lista de tarefas (GFM): entra como texto no começo da linha seguinte.
  let marker: MarkdownInline[] = [];
  for (const token of item.tokens) {
    if (token.type === 'checkbox') {
      marker = checkbox(token as Tokens.Checkbox);
      continue;
    }
    const block =
      token.type === 'text'
        ? ({ kind: 'inline', children: textInlines(token as Tokens.Text) } as const)
        : toBlock(token, levelOf, depth);
    if (!block) continue;
    if (marker.length > 0 && (block.kind === 'inline' || block.kind === 'paragraph')) {
      result.push({ ...block, children: [...marker, ...block.children] });
    } else {
      if (marker.length > 0) result.push({ kind: 'inline', children: marker });
      result.push(block);
    }
    marker = [];
  }
  if (marker.length > 0) result.push({ kind: 'inline', children: marker });
  return result;
}

function checkbox(token: Tokens.Checkbox): MarkdownInline[] {
  return plain(token.checked ? '[x] ' : '[ ] ');
}

function textInlines(text: Tokens.Text): MarkdownInline[] {
  return text.tokens ? inlines(text.tokens, 0) : plain(text.text);
}

function plain(text: string): MarkdownInline[] {
  return [{ kind: 'text', text }];
}

/**
 * `depth`: quantos negritos, itálicos ou links envolvem estes tokens.
 * `inLink`: se já estão dentro de um link, que não pode conter outro.
 */
function inlines(tokens: Token[], depth: number, inLink = false): MarkdownInline[] {
  return tokens.flatMap((token) => toInline(token, depth, inLink));
}

function toInline(token: Token, depth: number, inLink: boolean): MarkdownInline[] {
  switch (token.type) {
    case 'text': {
      const text = token as Tokens.Text;
      return text.tokens ? inlines(text.tokens, depth, inLink) : plain(text.text);
    }
    case 'escape':
      return plain((token as Tokens.Escape).text);
    case 'strong':
      if (depth >= MAX_INLINE_DEPTH) return plain(token.raw);
      return [
        { kind: 'strong', children: inlines((token as Tokens.Strong).tokens, depth + 1, inLink) },
      ];
    case 'em':
      if (depth >= MAX_INLINE_DEPTH) return plain(token.raw);
      return [{ kind: 'em', children: inlines((token as Tokens.Em).tokens, depth + 1, inLink) }];
    case 'codespan':
      return [{ kind: 'code', text: (token as Tokens.Codespan).text }];
    case 'br':
      return [{ kind: 'break' }];
    case 'link': {
      const link = token as Tokens.Link;
      // Link dentro de link (`[a <https://b>](https://a)`) fica só o texto.
      if (inLink) return inlines(link.tokens, depth, true);
      if (depth >= MAX_INLINE_DEPTH || !isSafeHref(link.href)) return plain(link.raw);
      return [{ kind: 'link', href: link.href, children: inlines(link.tokens, depth + 1, true) }];
    }
    case 'image':
      return plain((token as Tokens.Image).text);
    case 'checkbox':
      return checkbox(token as Tokens.Checkbox);
    default:
      return plain(token.raw);
  }
}

/** Caractere de controle (C0 ou DEL): o `URL` os descarta ou codifica em silêncio. */
function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (hasControlChar(trimmed)) return false;
  try {
    return SAFE_PROTOCOLS.has(new URL(trimmed).protocol);
  } catch {
    return false;
  }
}
