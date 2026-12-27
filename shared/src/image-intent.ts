import { z } from 'zod';
import { imageInputSchema, MAX_IMAGES_PER_MESSAGE } from './chat';
import { MAX_IMAGE_PROMPT_CHARS } from './image-generation';

/**
 * Intenção de gerar imagem no texto do compositor (#152), detectada no
 * navegador, sem chamar modelo:
 *
 * - `clear`: imperativo direto de geração no início da frase ("gere uma
 *   imagem de…", "desenhe um gato"), no máximo depois de cortesia da lista
 *   fechada (`COURTESY_PREFIX`: "por favor", "você pode", "quero que você",
 *   "agora"…), e sem recusa, pergunta de como fazer ou termo técnico em
 *   nenhum ponto antes do verbo, nem em outra frase; a tela liga o chip
 *   "Gerar imagem", que o usuário pode recusar no ×. Qualquer outra coisa
 *   antes do verbo rebaixa: recusa ou pergunta colada ao verbo (sem vírgula,
 *   ";" ou fim de frase entre eles; ":", travessão e quebra de linha não
 *   separam) vira `none`, o resto `ambiguous`;
 * - `ambiguous`: fala de imagem sem pedir para gerar ("foto de um pôr do
 *   sol", "me mostre uma foto"); o envio pergunta antes, no cartão da conversa;
 * - `none`: o resto, inclusive perguntas sobre imagens, análise da imagem
 *   anexada, os sentidos técnicos (imagem Docker, ISO) e as negações ("não
 *   gere uma imagem", "sem imagem"); negação com outro pedido explícito é
 *   `ambiguous`, nunca `clear`.
 *
 * Erra para o lado do `none`: um falso positivo pergunta ou cobra sem motivo;
 * a faísca segue como atalho para o que escapar.
 */
export type ImageIntent = 'clear' | 'ambiguous' | 'none';

/** Substantivos de imagem (sem acento, minúsculos). */
const NOUN =
  '(?:imagem|imagens|foto|fotos|fotografia|fotografias|ilustracao|ilustracoes|desenho|desenhos|figura|figuras|pintura|pinturas|logo|logotipo|icone|wallpaper|papel de parede|arte|retrato|avatar|poster|banner|figurinha|sticker|mascote|thumbnail|capa)';

/** Verbos de criação no imperativo, no infinitivo e de desejo. */
const CREATE =
  '(?:gere|gera|gerar|crie|cria|criar|faca|faz|fazer|produza|produzir|elabore|elaborar|monte|montar|renderize|renderiza|renderizar|quero|queria|gostaria de)';

/** Verbos que já são desenhar: o objeto basta ("desenhe um gato"). */
const DRAW =
  '(?:desenhe|desenha|desenhar|ilustre|ilustra|ilustrar|pinte|pinta|pintar|renderize|renderiza|renderizar)';

/** Palavras que podem ficar entre o verbo e o substantivo. */
const FILLER =
  '(?:um|uma|uns|umas|o|a|os|as|me|mim|pra|para|nova|novo|outra|outro|bela|belo|linda|lindo|bonita|bonito|realista|simples|pequena|pequeno|grande|alguma|algum|duas|tres|\\d+|so|apenas|ai|aqui|minha|meu)';

const CREATE_NOUN = new RegExp(`\\b${CREATE}(?:\\s+${FILLER}){0,4}\\s+${NOUN}\\b`, 'g');
const DRAW_OBJECT = new RegExp(`\\b${DRAW}\\s+(?:${FILLER}\\s+){0,3}(\\w+)`, 'g');

/**
 * O que pode vir antes do verbo de geração na oração para ainda ser `clear`
 * (#152, QA da Lupa): só cortesia ou pedido, em lista fechada. Qualquer outra
 * coisa ("evite", "sem", "me diga como", "talvez") rebaixa o pedido.
 */
const COURTESY_PREFIX =
  /^(?:(?:por favor|pode|podia|poderia|consegue|conseguiria|voce|vc|quero que|me|agora|ola|oi)\s+)*$/;

/** Antes do verbo, recusa a geração: o rebaixado vira `none`. */
const REFUSAL_PREFIX =
  /\b(?:nao|nem|nunca|jamais|sem|evite|evita|evitar|proibido|proibida|proibidos|vedado|vedada|dispenso|dispensa|pare|parar|para de|deixe|deixa|deixar|chega|nada)\b/;

/** Antes do verbo, pergunta como fazer ou se dá: o rebaixado vira `none`. */
const HOW_PREFIX =
  /\b(?:como|qual|quais|onde|posso|possivel|da pra|tem como|de que forma|maneira|jeito|melhor|ensin\w*|explic\w*)\b/;

/**
 * Fim de frase: o `normalize` troca "." e "!" por `|` e mantém o "?". Só ele
 * abre frase nova para a cortesia; a recusa de antes continua valendo.
 */
const SENTENCE_BREAK = /[|?]/;
/** Vírgula e ";" (o `normalize` troca por `,`) ou fim de frase. */
const CLAUSE_BREAK = /[|?,]/;
const POLITE = '(?:(?:voce|vc)\\s+)?(?:pode|poderia|podia|consegue|conseguiria|da pra|tem como)';

/** Começa pelo substantivo e segue com a descrição: "imagem de um gato". */
const NOUN_FIRST = new RegExp(
  `^(?:uma?\\s+)?${NOUN}\\s+(?:de|do|da|dos|das|com|para|pra|mostrando)\\s+\\w`,
);
/** Pedido de ver ou receber, que pode ser uma foto real: "me mostre uma foto". */
const SHOW = new RegExp(
  `\\b(?:me\\s+(?:mostre|mostra|manda|mande|envie|envia|de|da)|quero ver|preciso de)(?:\\s+${FILLER}){0,3}\\s+${NOUN}\\b`,
);

/** Objetos abstratos de "desenhe": plano, arquitetura… pedem diagrama ou texto. */
const ABSTRACT =
  /^(?:arquitetura|plano|planos|estrategia|processo|fluxo|solucao|projeto|roteiro|cronograma|sistema|modelo|esquema|estrutura|proposta|cenario)$/;

/** Abertura de pergunta ou de pedido de texto: a resposta é texto. */
const TEXT_START =
  /^(?:o que|oque|como|qual|quais|por que|porque|pq|quando|onde|quem|quanto|quantos|quantas|existe|e possivel|sabe|voce sabe|voce gera|vc gera|descreva|descrever|analise|analisar|explique|explicar|resuma|resumir|traduza|traduzir|transcreva|leia|identifique|liste|escreva|escrever|redija|redigir|corrija|revise|compare|avalie|comente|interprete|sugira|sugerir|recomende|indique|cite|imagine|melhore|desenvolva)\b/;

/**
 * Termos técnicos na frase (container, disco, VM). Só rebaixam o pedido sem
 * verbo explícito ou o que vem antes dele ("crie um Dockerfile que gere uma
 * imagem"); depois do pedido, são parte da cena ("disco voador", "logo do
 * Docker").
 */
const TECHNICAL =
  /\b(?:docker|dockerfile|container|conteiner|kubernetes|iso|maquina virtual|vm|disco)\b/;

/** "Imagem" no sentido técnico, colado ao termo: imagem Docker, ISO, de disco. */
const TECHNICAL_IMAGE =
  /\bimage(?:m|ns)\s+(?:(?:de|do|da)\s+)?(?:docker|container|conteiner|kubernetes|iso|maquina virtual|vm|disco(?!\s+(?:voador|voadores|de vinil|vinil)))\b/;

/**
 * Pede texto sobre a imagem, não uma imagem: resumo, prompt, legenda. Como o
 * técnico, só vale antes do pedido explícito ("faça um prompt para gerar uma
 * imagem"); depois dele, é um extra ("e escreva uma legenda").
 */
const TEXT_ABOUT = new RegExp(
  `\\b(?:resumo|descricao|analise|prompt|legenda|texto|explicacao|lista|critica)\\b[^.?!]*\\b${NOUN}\\b`,
);

/** Palavras entre a negação e o verbo: "não precisa", "não é para", "nem pense em". */
const NEG_LINK =
  '(?:me|mim|precisa|precisas|preciso|quero|queria|e|eh|para|pra|vai|va|pode|deve|tem que|pense|pensa|em|mais|voce|vc|precisa de)';

/** Verbo negado: "não gere", "não quero", "não precisa desenhar", "não me mande". */
const NEGATED_ACTION = new RegExp(
  `\\b(?:nao|nem|nunca|jamais)(?:\\s+${NEG_LINK}){0,3}\\s+(?:${CREATE}|${DRAW}|mostre|mostra|manda|mande|envie|envia)\\b`,
  'g',
);

/** Substantivo negado: "sem imagem", "nada de imagem", "não uma foto". */
const NEGATED_NOUN = new RegExp(
  `\\b(?:sem|nada de|nenhuma|nenhum|nao)(?:\\s+${FILLER}){0,2}\\s+${NOUN}\\b`,
  'g',
);

function normalize(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      // Ponto e "!" fecham a frase; vírgula e ";" separam orações. Dois-pontos,
      // travessão e quebra de linha não separam a instrução do verbo.
      .replace(/[.!]+/g, ' | ')
      .replace(/[,;]+/g, ' , ')
      .replace(/[^\p{L}\p{N}\s?|,]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(?:[|,]\s*)+/, '')
      .replace(/^(?:por favor|ola|oi)(?:\s*[|,])?\s+/, '')
  );
}

/** O substantivo não tem descrição depois: "consegue gerar imagens?". */
function bareQuestion(text: string): boolean {
  return text.endsWith('?') && new RegExp(`${NOUN}\\s*\\?$`).test(text);
}

/** O filtro vale sem pedido explícito ou quando aparece antes dele. */
function vetoes(filter: RegExp, text: string, explicitAt: number | null): boolean {
  const found = filter.exec(text);
  return found !== null && (explicitAt === null || found.index < explicitAt);
}

/** Pedido explícito no texto: onde começa, o que vem antes dele e o objeto de "desenhe". */
interface Explicit {
  index: number;
  before: string;
  drawn: string | null;
}

function explicitRequests(text: string): Explicit[] {
  const found = [
    ...[...text.matchAll(CREATE_NOUN)].map((m) => ({ index: m.index, drawn: null })),
    ...[...text.matchAll(DRAW_OBJECT)].map((m) => ({ index: m.index, drawn: m[1] ?? '' })),
  ].sort((a, b) => a.index - b.index);
  return found.map(({ index, drawn }) => ({ index, drawn, before: text.slice(0, index) }));
}

/** O trecho depois da última quebra (`breaks`) antes do verbo. */
function lastSegment(before: string, breaks: RegExp): string {
  return (before.split(breaks).at(-1) ?? '').trim();
}

/** Recusa ou pergunta de como fazer no trecho, em qualquer ponto. */
function refusesOrAsks(segment: string): boolean {
  return REFUSAL_PREFIX.test(segment) || HOW_PREFIX.test(segment);
}

/**
 * Imperativo direto (#152, QA da Lupa): só cortesia entre o início da frase e
 * o verbo, e nenhuma recusa ou pergunta de como fazer antes dele no texto
 * inteiro. Frase anterior com recusa ou pergunta não deixa a nova ser `clear`.
 */
function isDirect(request: Explicit): boolean {
  const sentence = lastSegment(request.before, SENTENCE_BREAK)
    .replace(/\s*,\s*/g, ' ')
    .trim();
  return COURTESY_PREFIX.test(`${sentence} `.trimStart()) && !refusesOrAsks(request.before);
}

/** Intenção do texto sem negação (já tirada por `detectImageIntent`). */
function affirmedIntent(text: string): ImageIntent {
  if (TECHNICAL_IMAGE.test(text) || bareQuestion(text)) return 'none';
  const polite = new RegExp(`^${POLITE}\\s+(?:me\\s+)?(?:${CREATE}|${DRAW})\\b`).test(text);
  if (!polite && TEXT_START.test(text)) return 'none';
  const requests = explicitRequests(text);
  // Clear só com o imperativo no início da frase, no máximo depois de cortesia.
  const direct = requests.find(isDirect);
  if (direct) {
    // O verbo explícito vence os filtros que vêm depois dele (#152, QA da Lupa).
    if (vetoes(TECHNICAL, text, direct.index) || vetoes(TEXT_ABOUT, text, direct.index)) {
      return 'none';
    }
    return direct.drawn !== null && ABSTRACT.test(direct.drawn) ? 'ambiguous' : 'clear';
  }
  if (requests.length > 0) {
    // Algo antes do verbo: filtro, ou recusa e pergunta coladas a ele, dão
    // `none`; o resto é duvidoso, e o cartão pergunta antes, sem cobrar.
    if (TECHNICAL.test(text) || TEXT_ABOUT.test(text)) return 'none';
    const doubtful = requests.some(
      (request) => !refusesOrAsks(lastSegment(request.before, CLAUSE_BREAK)),
    );
    return doubtful ? 'ambiguous' : 'none';
  }
  if (vetoes(TECHNICAL, text, null) || vetoes(TEXT_ABOUT, text, null)) return 'none';
  if (NOUN_FIRST.test(text) || SHOW.test(text)) return 'ambiguous';
  return 'none';
}

/** O padrão seguido do resto da oração, até a próxima quebra. */
function withClause(pattern: RegExp): RegExp {
  return new RegExp(`${pattern.source}[^|?,]*`, 'g');
}

export function detectImageIntent(prompt: string): ImageIntent {
  if (prompt.includes('```')) return 'none';
  const text = normalize(prompt);
  if (text === '' || text.length > MAX_IMAGE_PROMPT_CHARS) return 'none';
  // Negação nunca liga a geração: sem outro pedido explícito, `none`; com ele
  // ("gere um gato, não uma foto"), é duvidoso e o cartão pergunta antes. A
  // negação leva junto o resto da sua oração, até a vírgula ou o fim da frase.
  const affirmed = text
    .replace(withClause(NEGATED_ACTION), ' ')
    .replace(withClause(NEGATED_NOUN), ' ');
  if (affirmed !== text) return affirmedIntent(affirmed) === 'clear' ? 'ambiguous' : 'none';
  return affirmedIntent(text);
}

/** `kind` da mensagem que é um cartão de desambiguação na conversa. */
export const IMAGE_INTENT_KIND = 'image_intent';

/**
 * Estado do cartão: `pending` espera a escolha, sem padrão nem prazo; `image`
 * e `text` foram escolhidos; `dismissed` foi descartado por outra mensagem.
 * Só o `pending` aparece na conversa.
 */
export const imageIntentStateSchema = z.enum(['pending', 'image', 'text', 'dismissed']);

export type ImageIntentState = z.infer<typeof imageIntentStateSchema>;

/**
 * `POST /image-intents` (chat novo) e `POST /conversations/:id/image-intents`:
 * grava o cartão com o prompt ambíguo e a imagem anexada, se houver, que segue
 * no caminho do texto. Nada é reservado nem cobrado. O mesmo `requestId`
 * devolve o mesmo cartão.
 */
export const imageIntentRequestSchema = z.strictObject({
  requestId: z.uuid(),
  prompt: z.string().trim().min(1).max(MAX_IMAGE_PROMPT_CHARS),
  images: z.array(imageInputSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
});

export type ImageIntentRequest = z.infer<typeof imageIntentRequestSchema>;

export const imageIntentResponseSchema = z.object({
  conversationId: z.string().min(1),
  intentId: z.string().min(1),
});

export type ImageIntentResponse = z.infer<typeof imageIntentResponseSchema>;
