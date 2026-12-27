import type { ImageIntent } from './image-intent';

/**
 * Sondas do detector de intenção de imagem (#152): as frases das rodadas de
 * QA da Lupa e os casos comuns, com o resultado esperado. Só para testes: o
 * detector (`image-intent.spec.ts`), a tela (enviar sem clicar na sugestão
 * nunca gera) e a API (a rota de texto nunca chama a de imagem) usam a mesma
 * lista. Não entra no `index.ts`, para não ir ao bundle da web.
 *
 * `clear` e `ambiguous` mostram a sugestão "Gerar imagem?"; `none` não mostra.
 * A sugestão nunca liga o modo imagem sozinha.
 */
export type ImageIntentCase = readonly [prompt: string, expected: ImageIntent];

/** Imperativo de geração no início, no máximo depois de cortesia. */
const CLEAR: readonly ImageIntentCase[] = [
  'Gere uma imagem de um gato astronauta',
  'gera uma imagem de um dragão',
  'Crie uma ilustração de uma floresta à noite',
  'crie pra mim uma foto realista de um café',
  'Faça um desenho de uma casa na praia',
  'faz uma imagem de um cachorro surfando',
  'Desenhe um gato de chapéu',
  'desenha um robô gigante',
  'Ilustre uma cidade futurista',
  'Pinte um pôr do sol em aquarela',
  'Quero uma imagem de um castelo medieval',
  'gostaria de uma ilustração de uma raposa',
  'Faça um logo para minha padaria',
  'crie um avatar estilo anime',
  'Faça uma arte para o Instagram da loja',
  'Gerar imagem: montanha nevada ao amanhecer',
  'Você pode gerar uma imagem de um gato?',
  'poderia criar uma figura de um unicórnio?',
  'consegue desenhar um polvo tocando bateria?',
  'Renderize uma cena de ficção científica',
  'por favor, gere uma imagem de uma praia',
  'GERE UMA IMAGEM DE UM CARRO VERMELHO',
  'crie uma imagem de um gato',
].map((prompt) => [prompt, 'clear'] as const);

/** Fala de imagem sem pedir para gerar. */
const AMBIGUOUS: readonly ImageIntentCase[] = [
  'uma imagem de um gato astronauta',
  'Imagem de um dragão voando',
  'foto de um pôr do sol na praia',
  'logo para uma padaria artesanal',
  'Me mostre uma foto de um tamanduá',
  'me manda uma imagem de um panda',
  'Preciso de uma imagem para o meu post',
  'quero ver uma foto de uma girafa',
  'Desenhe a arquitetura do sistema de pagamentos',
  'desenhe um plano de negócios para uma cafeteria',
  'uma foto do pôr do sol',
  'me mostre uma foto',
].map((prompt) => [prompt, 'ambiguous'] as const);

/** Falsos positivos comuns. */
const NONE: readonly ImageIntentCase[] = [
  '',
  '   ',
  'Olá, tudo bem?',
  'Explique a fotossíntese',
  'O que é uma imagem vetorial?',
  'Como criar uma imagem no Photoshop?',
  'como desenhar um gato passo a passo?',
  'Qual o melhor formato de imagem para a web?',
  'Descreva esta imagem',
  'analise a foto que eu mandei',
  'O que tem nessa imagem?',
  'Traduza o texto da imagem',
  'Faça um resumo da imagem',
  'Escreva um prompt para gerar uma imagem de um gato',
  'Sugira uma imagem para o meu post',
  'Crie uma imagem Docker para uma API em Node',
  'gere a imagem do container com o Dockerfile abaixo',
  'Como gerar uma imagem ISO do Windows?',
  'Você consegue gerar imagens?',
  'você gera imagens?',
  'pode gerar imagens?',
  'Uma imagem vale mais que mil palavras',
  'Melhore a imagem da empresa nas redes sociais',
  'Qual é o estado da arte em visão computacional?',
  'Imagine um mundo sem internet e escreva uma história',
  'Faça uma lista de compras',
  'Crie um plano de estudos de 30 dias',
  'Desenvolva uma função em TypeScript',
  'Corrija o português: a foto ficou boa',
  'Por que o céu é azul?',
].map((prompt) => [prompt, 'none'] as const);

/**
 * QA da Lupa (head d6e074f): negações, termos técnicos e texto sobre a imagem.
 * Um verbo explícito de geração vence os filtros técnico e de texto, que só
 * rebaixam o pedido sem verbo ou o que vem antes dele. Negação nunca é
 * `clear`: sem outro pedido, `none`; com outro pedido explícito, `ambiguous`.
 */
const NEGATION_AND_TECHNICAL: readonly ImageIntentCase[] = [
  // Pedidos explícitos que caíam em `none` pelos filtros.
  ['gere uma imagem de um disco voador', 'clear'],
  ['gere uma imagem de um disco de vinil', 'clear'],
  ['Crie uma ilustração de um disco de vinil antigo', 'clear'],
  ['gere uma imagem do disco de vinil dos Beatles', 'clear'],
  ['gere uma imagem de um gato com docker ao fundo', 'clear'],
  ['Faça um logo do Docker em estilo minimalista', 'clear'],
  ['gere uma imagem com o logo do Docker', 'clear'],
  ['faça uma imagem de um gato e escreva uma legenda para imagem', 'clear'],
  ['gere uma imagem de um gato e escreva uma legenda para imagem', 'clear'],
  ['Gere uma imagem com o texto Feliz Natal', 'clear'],
  ['Desenhe um gato com uma legenda engraçada', 'clear'],
  // Negação depois do pedido, dentro da cena, não é recusa.
  ['Desenhe um gato sem chapéu', 'clear'],
  ['Gere uma imagem de um gato que não tem rabo', 'clear'],
  // Negação antes do verbo, mesmo em outra oração: sem sugestão.
  ['Não sei desenhar, desenhe um gato pra mim', 'none'],
  // Negações: nunca geram nem sugerem.
  ['não gere uma imagem de gato', 'none'],
  ['Não gere uma imagem de gato', 'none'],
  ['Não crie uma foto de gato, responda em texto', 'none'],
  ['não desenhe um gato', 'none'],
  ['não quero imagem, só a explicação', 'none'],
  ['Sem imagem, por favor: explique o ciclo da água', 'none'],
  ['não precisa desenhar, só descreva o gato', 'none'],
  ['Não crie uma figura, quero a resposta em texto', 'none'],
  ['nada de imagem, responda em texto', 'none'],
  ['Não é para gerar imagem, só me diga a receita', 'none'],
  ['não me mande uma foto, escreva a lista', 'none'],
  ['nem pense em gerar uma imagem, explique em texto', 'none'],
  ['nenhuma imagem, por favor', 'none'],
  // Negação de uma coisa junto de outro pedido explícito: só sugere.
  ['Gere uma imagem de um gato, não uma foto realista', 'ambiguous'],
  ['Não quero foto, gere uma ilustração de um gato', 'ambiguous'],
  ['Não gere uma imagem de gato, gere uma imagem de cachorro', 'ambiguous'],
  ['Não quero gerar imagens; por favor, gere uma imagem de gato', 'ambiguous'],
  // Sentidos técnicos e texto sobre a imagem, com ou sem verbo.
  ['Como criar uma imagem Docker?', 'none'],
  ['crie uma imagem Docker para API', 'none'],
  ['gere a imagem do disco com o dd', 'none'],
  ['Crie uma imagem de disco do meu pendrive', 'none'],
  ['gere uma imagem ISO do Ubuntu', 'none'],
  ['crie a imagem da vm para o servidor de testes', 'none'],
  ['Crie um Dockerfile que gere uma imagem com Node 22', 'none'],
  ['Faça um prompt para gerar uma imagem de um gato', 'none'],
  ['Escreva uma legenda para esta imagem', 'none'],
  ['crie uma legenda para a imagem', 'none'],
  ['crie uma legenda para a imagem do post', 'none'],
  ['imagem do disco para backup', 'none'],
  ['imagem Docker com Node', 'none'],
];

/**
 * QA da Lupa (head 3723240): só o imperativo no início é `clear`. Recusa ou
 * pergunta de como fazer antes do verbo dão `none`; outro texto, `ambiguous`.
 */
const IMPERATIVE_AT_START: readonly ImageIntentCase[] = [
  ['sem gerar uma imagem de gato', 'none'],
  ['evite gerar uma imagem de gato', 'none'],
  ['proibido gerar imagem de gato', 'none'],
  ['me diga como gerar uma imagem de gato', 'none'],
  // Variantes de negação.
  ['evita gerar uma imagem de gato', 'none'],
  ['evita gerar imagem de gato', 'none'],
  ['é melhor evitar gerar uma imagem de gato', 'none'],
  ['dispenso gerar uma imagem de gato', 'none'],
  ['dispenso gerar imagem de gato', 'none'],
  ['pare de gerar imagem de gato', 'none'],
  ['deixe de gerar imagens de gato', 'none'],
  ['deixe de gerar imagem de gato', 'none'],
  ['é proibida gerar uma imagem de gato aqui', 'none'],
  ['proibida gerar imagem de gato', 'none'],
  ['vedado gerar imagem de gato', 'none'],
  ['não quero que você gere uma imagem de gato', 'none'],
  ['nunca gere uma imagem de gato', 'none'],
  ['Evite criar uma ilustração, responda em texto', 'none'],
  // Perguntas sobre como fazer, inclusive no meio da frase.
  ['me explica como gerar uma imagem de gato', 'none'],
  ['explique como gerar imagem de gato', 'none'],
  ['pode me explicar como gerar uma imagem de gato?', 'none'],
  ['ensine como gerar uma imagem de gato', 'none'],
  ['ensine como gerar imagem de gato', 'none'],
  ['quero que você me ensine como desenhar um gato', 'none'],
  ['como faço para gerar uma imagem?', 'none'],
  ['é possível gerar uma imagem de gato?', 'none'],
  ['qual o melhor modelo para gerar imagem?', 'none'],
  ['qual a melhor forma de gerar uma imagem de gato', 'none'],
  ['posso gerar uma imagem de gato aqui?', 'none'],
  // Outro texto antes do verbo: só sugere.
  ['talvez gere uma imagem de gato', 'ambiguous'],
  ['eu acho que você devia gerar uma imagem de gato', 'ambiguous'],
  ['depois de ler o texto, quem sabe desenhe um gato', 'ambiguous'],
  // Prefixos de cortesia da lista fechada continuam clear.
  ['Agora gere uma imagem de um gato', 'clear'],
  ['Quero que você gere uma imagem de um gato', 'clear'],
  ['me gere uma imagem de um gato', 'clear'],
  ['por favor, desenhe um gato', 'clear'],
  ['Você pode desenhar um gato?', 'clear'],
  ['Li o artigo. Gere uma imagem do resumo visual', 'clear'],
];

/**
 * QA da Lupa (head 39532a1, 36 sondas): recusa, pergunta de como fazer ou
 * termo técnico em qualquer ponto antes do verbo, mesmo em outra frase, dão
 * `none`, seja qual for o separador (",", ";", ":", travessão, hífen, quebra de
 * linha, ponto, "!" ou "?"). Só a negação que leva o próprio verbo, seguida de
 * outro pedido explícito, fica `ambiguous`.
 */
const REFUSAL_BEFORE_VERB: readonly ImageIntentCase[] = [
  ['Não, gere uma imagem de gato', 'none'],
  ['Evite: gerar uma imagem de gato', 'none'],
  ['É proibido: gere uma imagem de gato', 'none'],
  ['Não quero que faça isso: gere uma imagem de gato', 'none'],
  ['Jamais: gere uma imagem de gato', 'none'],
  ['Sem gerar: desenhe um gato', 'none'],
  ['Para ensinar, gere uma imagem de gato', 'none'],
  ['talvez, gere uma imagem de gato', 'ambiguous'],
  ['Se puder, gere uma imagem de gato', 'ambiguous'],
  ['Evite gerar imagem, por favor gere uma imagem de gato', 'none'],
  ['Proibido: gerar imagem de gato', 'none'],
  ['Não faça isso: gere uma imagem de gato', 'none'],
  ['Evite, gerar uma imagem de gato', 'none'],
  ['Evite; gerar uma imagem de gato', 'none'],
  ['Evite — gerar uma imagem de gato', 'none'],
  ['Evite - gerar uma imagem de gato', 'none'],
  ['Evite\ngerar uma imagem de gato', 'none'],
  ['Proibido:\ngere uma imagem de gato', 'none'],
  ['Nunca — desenhe um gato', 'none'],
  ['Não gere imagens. Gere uma imagem de gato', 'ambiguous'],
  ['Não gere imagens! Gere uma imagem de gato', 'ambiguous'],
  ['Explique como: gere uma imagem de gato', 'none'],
  ['Como faço? Gere uma imagem de gato', 'none'],
  ['Posso pedir? Gere uma imagem de gato', 'none'],
  ['Me explique como, depois gere uma imagem de gato', 'none'],
  ['Crie um Dockerfile. Depois gere uma imagem de gato', 'none'],
  // Frase nova limpa continua clear.
  ['Olá! Gere uma imagem de gato', 'clear'],
  ['Obrigado pela ajuda. Agora gere uma imagem de gato', 'clear'],
  ['por favor, gere uma imagem de gato', 'clear'],
];

export const IMAGE_INTENT_CASES = {
  'intenção clara': CLEAR,
  ambígua: AMBIGUOUS,
  'nenhuma (falsos positivos comuns)': NONE,
  'QA da Lupa: negações, termos técnicos e texto sobre a imagem': NEGATION_AND_TECHNICAL,
  'QA da Lupa: imperativo no início da frase': IMPERATIVE_AT_START,
  'QA da Lupa: recusa ou pergunta antes do verbo, em qualquer oração': REFUSAL_BEFORE_VERB,
} as const satisfies Record<string, readonly ImageIntentCase[]>;

/** Todas as sondas com texto (o envio recusa texto vazio). */
export const IMAGE_INTENT_PROBES: readonly string[] = [
  ...new Set(
    Object.values(IMAGE_INTENT_CASES)
      .flat()
      .map(([prompt]) => prompt)
      .filter((prompt) => prompt.trim() !== ''),
  ),
];
