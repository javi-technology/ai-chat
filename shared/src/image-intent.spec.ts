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

  it('descrição maior que o limite da geração não é intenção clara', () => {
    const prompt = `Gere uma imagem de ${'um gato '.repeat(MAX_IMAGE_PROMPT_CHARS)}`;
    expect(detectImageIntent(prompt)).toBe('none');
  });

  it('bloco de código não é pedido de imagem', () => {
    expect(detectImageIntent('Gere uma imagem com este código:\n```js\ndraw()\n```')).toBe('none');
  });
});
