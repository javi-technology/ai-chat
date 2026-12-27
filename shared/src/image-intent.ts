import { z } from 'zod';
import { imageInputSchema, MAX_IMAGES_PER_MESSAGE } from './chat';
import { MAX_IMAGE_PROMPT_CHARS } from './image-generation';

/**
 * Intenção de gerar imagem no texto do compositor (#152), detectada no
 * navegador, sem chamar modelo:
 *
 * - `clear`: pedido explícito ("gere uma imagem de…", "desenhe um gato"); a
 *   tela liga o chip "Gerar imagem", que o usuário pode recusar no ×;
 * - `ambiguous`: fala de imagem sem pedir para gerar ("foto de um pôr do
 *   sol", "me mostre uma foto"); o envio pergunta antes, no cartão da conversa;
 * - `none`: o resto, inclusive perguntas sobre imagens, análise da imagem
 *   anexada e os sentidos técnicos (imagem Docker, ISO).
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

const CREATE_NOUN = new RegExp(`\\b${CREATE}(?:\\s+${FILLER}){0,4}\\s+${NOUN}\\b`);
const DRAW_OBJECT = new RegExp(`\\b${DRAW}\\s+(?:${FILLER}\\s+){0,3}(\\w+)`);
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

/** Sentidos técnicos de "imagem": a de container, de disco. */
const TECHNICAL =
  /\b(?:docker|dockerfile|container|conteiner|kubernetes|iso|maquina virtual|vm|disco)\b/;

/** Pede texto sobre a imagem, não uma imagem: resumo, prompt, legenda. */
const TEXT_ABOUT = new RegExp(
  `\\b(?:resumo|descricao|analise|prompt|legenda|texto|explicacao|lista|critica)\\b[^.?!]*\\b${NOUN}\\b`,
);

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s?:]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:por favor|ola|oi)\s+/, '');
}

/** O substantivo não tem descrição depois: "consegue gerar imagens?". */
function bareQuestion(text: string): boolean {
  return text.endsWith('?') && new RegExp(`${NOUN}\\s*\\?$`).test(text);
}

export function detectImageIntent(prompt: string): ImageIntent {
  if (prompt.includes('```')) return 'none';
  const text = normalize(prompt);
  if (text === '' || text.length > MAX_IMAGE_PROMPT_CHARS) return 'none';
  if (TECHNICAL.test(text) || TEXT_ABOUT.test(text) || bareQuestion(text)) return 'none';
  const polite = new RegExp(`^${POLITE}\\s+(?:me\\s+)?(?:${CREATE}|${DRAW})\\b`).test(text);
  if (!polite && TEXT_START.test(text)) return 'none';
  if (CREATE_NOUN.test(text)) return 'clear';
  const draw = DRAW_OBJECT.exec(text);
  if (draw) return ABSTRACT.test(draw[1] ?? '') ? 'ambiguous' : 'clear';
  if (NOUN_FIRST.test(text) || SHOW.test(text)) return 'ambiguous';
  return 'none';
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
