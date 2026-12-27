import { describe, expect, it } from 'vitest';
import { detectImageIntent } from './image-intent';
import { MAX_IMAGE_PROMPT_CHARS } from './image-generation';

describe('detectImageIntent (#152)', () => {
  describe('intenção clara', () => {
    it.each([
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
    ])('"%s"', (prompt) => {
      expect(detectImageIntent(prompt)).toBe('clear');
    });
  });

  describe('ambígua', () => {
    it.each([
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
    ])('"%s"', (prompt) => {
      expect(detectImageIntent(prompt)).toBe('ambiguous');
    });
  });

  describe('nenhuma (falsos positivos comuns)', () => {
    it.each([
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
      'Uma imagem vale mais que mil palavras',
      'Melhore a imagem da empresa nas redes sociais',
      'Qual é o estado da arte em visão computacional?',
      'Imagine um mundo sem internet e escreva uma história',
      'Faça uma lista de compras',
      'Crie um plano de estudos de 30 dias',
      'Desenvolva uma função em TypeScript',
      'Corrija o português: a foto ficou boa',
      'Por que o céu é azul?',
    ])('"%s"', (prompt) => {
      expect(detectImageIntent(prompt)).toBe('none');
    });
  });

  describe('QA da Lupa: negações, termos técnicos e texto sobre a imagem', () => {
    // Um verbo explícito de geração vence os filtros técnico e de texto, que
    // só rebaixam o pedido sem verbo ou o que vem antes dele. Negação nunca é
    // `clear`: sem outro pedido, `none`; com outro pedido explícito, `ambiguous`.
    it.each<[string, 'clear' | 'ambiguous' | 'none']>([
      // Pedidos explícitos que caíam em `none` pelos filtros.
      ['gere uma imagem de um disco voador', 'clear'],
      ['Crie uma ilustração de um disco de vinil antigo', 'clear'],
      ['gere uma imagem do disco de vinil dos Beatles', 'clear'],
      ['gere uma imagem de um gato com docker ao fundo', 'clear'],
      ['Faça um logo do Docker em estilo minimalista', 'clear'],
      ['gere uma imagem com o logo do Docker', 'clear'],
      ['faça uma imagem de um gato e escreva uma legenda para imagem', 'clear'],
      ['Gere uma imagem com o texto Feliz Natal', 'clear'],
      ['Desenhe um gato com uma legenda engraçada', 'clear'],
      // Negação dentro de outra frase não é recusa do pedido.
      // Desde o QA do head 39532a1: o "não" antes do verbo, mesmo em outra
      // oração, impede o clear; a vírgula deixa duvidoso.
      ['Não sei desenhar, desenhe um gato pra mim', 'ambiguous'],
      ['Desenhe um gato sem chapéu', 'clear'],
      ['Gere uma imagem de um gato que não tem rabo', 'clear'],
      // Negações: nunca geram.
      ['não gere uma imagem de gato', 'none'],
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
      // Negação junto de outro pedido explícito: duvidoso, pergunta antes.
      ['Gere uma imagem de um gato, não uma foto realista', 'ambiguous'],
      ['Não quero foto, gere uma ilustração de um gato', 'ambiguous'],
      // Sentidos técnicos e texto sobre a imagem, com ou sem verbo.
      ['Como criar uma imagem Docker?', 'none'],
      ['gere a imagem do disco com o dd', 'none'],
      ['Crie uma imagem de disco do meu pendrive', 'none'],
      ['gere uma imagem ISO do Ubuntu', 'none'],
      ['crie a imagem da vm para o servidor de testes', 'none'],
      ['Crie um Dockerfile que gere uma imagem com Node 22', 'none'],
      ['Faça um prompt para gerar uma imagem de um gato', 'none'],
      ['Escreva uma legenda para esta imagem', 'none'],
      ['crie uma legenda para a imagem do post', 'none'],
      ['imagem do disco para backup', 'none'],
      ['imagem Docker com Node', 'none'],
    ])('"%s" → %s', (prompt, expected) => {
      expect(detectImageIntent(prompt)).toBe(expected);
    });
  });

  describe('regra invertida: clear só com o imperativo no início da frase ou oração', () => {
    // Clear exige o verbo de geração no início (da frase ou depois de vírgula,
    // ponto…), no máximo depois de um prefixo de cortesia da lista fechada.
    // Qualquer outra coisa antes do verbo rebaixa: negação e pergunta sobre
    // como fazer dão `none`; o resto, `ambiguous` (o cartão pergunta, sem cobrar).
    it.each<[string, 'clear' | 'ambiguous' | 'none']>([
      // QA da Lupa no head 3723240.
      ['sem gerar uma imagem de gato', 'none'],
      ['evite gerar uma imagem de gato', 'none'],
      ['proibido gerar imagem de gato', 'none'],
      ['me diga como gerar uma imagem de gato', 'none'],
      // Variantes de negação.
      ['evita gerar uma imagem de gato', 'none'],
      ['é melhor evitar gerar uma imagem de gato', 'none'],
      ['dispenso gerar uma imagem de gato', 'none'],
      ['pare de gerar imagem de gato', 'none'],
      ['deixe de gerar imagens de gato', 'none'],
      ['é proibida gerar uma imagem de gato aqui', 'none'],
      ['vedado gerar imagem de gato', 'none'],
      ['não quero que você gere uma imagem de gato', 'none'],
      ['nunca gere uma imagem de gato', 'none'],
      ['Evite criar uma ilustração, responda em texto', 'none'],
      // Perguntas sobre como fazer, inclusive no meio da frase.
      ['me explica como gerar uma imagem de gato', 'none'],
      ['pode me explicar como gerar uma imagem de gato?', 'none'],
      ['ensine como gerar uma imagem de gato', 'none'],
      ['quero que você me ensine como desenhar um gato', 'none'],
      ['como faço para gerar uma imagem?', 'none'],
      ['é possível gerar uma imagem de gato?', 'none'],
      ['qual o melhor modelo para gerar imagem?', 'none'],
      ['qual a melhor forma de gerar uma imagem de gato', 'none'],
      ['posso gerar uma imagem de gato aqui?', 'none'],
      // Outro texto antes do verbo: na dúvida, o cartão pergunta.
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
    ])('"%s" → %s', (prompt, expected) => {
      expect(detectImageIntent(prompt)).toBe(expected);
    });
  });

  describe('recusa ou pergunta em outra oração antes do verbo (QA da Lupa, head 39532a1)', () => {
    // Recusa, pergunta de como fazer ou filtro em qualquer ponto antes do verbo
    // impedem o clear. ":", "—", "-" e a quebra de linha não separam a recusa do
    // verbo (`none`); vírgula, ";", ponto, "!" e "?" separam, e o caso fica
    // duvidoso (`ambiguous`). Só "." "!" "?" abrem frase nova sem cortesia, e
    // ainda assim sem recusa nem pergunta antes.
    it.each<[string, 'clear' | 'ambiguous' | 'none']>([
      // As 10 divergências do adversarial.log.
      ['Não, gere uma imagem de gato', 'ambiguous'],
      ['Evite: gerar uma imagem de gato', 'none'],
      ['É proibido: gere uma imagem de gato', 'none'],
      ['Não quero que faça isso: gere uma imagem de gato', 'none'],
      ['Jamais: gere uma imagem de gato', 'none'],
      ['Sem gerar: desenhe um gato', 'none'],
      ['Para ensinar, gere uma imagem de gato', 'ambiguous'],
      ['talvez, gere uma imagem de gato', 'ambiguous'],
      ['Se puder, gere uma imagem de gato', 'ambiguous'],
      ['Evite gerar imagem, por favor gere uma imagem de gato', 'ambiguous'],
      // Exemplos do coordenador e separadores entre a recusa e o verbo.
      ['Proibido: gerar imagem de gato', 'none'],
      ['Não faça isso: gere uma imagem de gato', 'none'],
      ['Evite, gerar uma imagem de gato', 'ambiguous'],
      ['Evite; gerar uma imagem de gato', 'ambiguous'],
      ['Evite — gerar uma imagem de gato', 'none'],
      ['Evite - gerar uma imagem de gato', 'none'],
      ['Evite\ngerar uma imagem de gato', 'none'],
      ['Proibido:\ngere uma imagem de gato', 'none'],
      ['Nunca — desenhe um gato', 'none'],
      ['Não gere imagens. Gere uma imagem de gato', 'ambiguous'],
      ['Não gere imagens! Gere uma imagem de gato', 'ambiguous'],
      // Abre com pergunta: o texto todo é pergunta (`TEXT_START`), como em "Explique como:".
      ['Como faço? Gere uma imagem de gato', 'none'],
      ['Posso pedir? Gere uma imagem de gato', 'ambiguous'],
      ['Me explique como, depois gere uma imagem de gato', 'ambiguous'],
      ['Crie um Dockerfile. Depois gere uma imagem de gato', 'none'],
      // Frase nova limpa continua clear.
      ['Olá! Gere uma imagem de gato', 'clear'],
      ['Obrigado pela ajuda. Agora gere uma imagem de gato', 'clear'],
      ['por favor, gere uma imagem de gato', 'clear'],
    ])('"%s" → %s', (prompt, expected) => {
      expect(detectImageIntent(prompt)).toBe(expected);
    });
  });

  it('descrição maior que o limite da geração não é intenção clara', () => {
    const prompt = `Gere uma imagem de ${'um gato '.repeat(MAX_IMAGE_PROMPT_CHARS)}`;
    expect(detectImageIntent(prompt)).toBe('none');
  });

  it('bloco de código não é pedido de imagem', () => {
    expect(detectImageIntent('Gere uma imagem com este código:\n```js\ndraw()\n```')).toBe('none');
  });
});
