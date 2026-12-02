# Monetização de um chat com IA via OpenRouter

Análise de modelo de cobrança para um site de chat com IA feito do zero, com LLMs servidas pela OpenRouter, plano gratuito e assinatura paga. Pesquisa feita em dez/2026.

## Recomendação

Assinatura mensal com franquia de uso medida em custo (créditos), não "ilimitado", mais pacotes avulsos de recarga. Plano gratuito com teto diário por usuário.

## Por que não prometer uso ilimitado

- A OpenRouter repassa o preço dos modelos sem markup, mas cobra 5,5% (mínimo de US$ 0,80) na compra de créditos. Esse custo entra na sua conta.
- Um usuário pesado em modelo topo de linha pode custar mais do que o valor da assinatura. Por isso o limite precisa ser em custo, não em número de mensagens.

## O problema do plano gratuito

Os modelos `:free` da OpenRouter têm limite por conta (chave), não por usuário final:

- 20 requisições por minuto.
- 50 requisições por dia se você comprou menos de US$ 10 em créditos ao longo da vida da conta; 1.000 por dia a partir de US$ 10.

Como o limite vale para a sua chave, todos os usuários gratuitos somados ficariam em cerca de 1.000 requisições por dia. Isso não escala nem para algumas dezenas de pessoas.

O que funciona melhor:

- O plano Free usa modelos pagos muito baratos, com cota diária por usuário (por exemplo, 20 a 30 mensagens). O custo é de centavos por usuário ativo.
- Os modelos `:free` entram só como fallback ou extra.
- Exigir login e verificação de e-mail, para evitar abuso com múltiplas contas.

## Referência de preços no Brasil (out/2026)

| Serviço | Plano | Preço mensal |
|---|---|---|
| ChatGPT | Go | R$ 39,99 |
| ChatGPT | Plus | R$ 99,90 |
| Google | AI Plus | R$ 24,99 |
| Google | AI Pro | R$ 96,99 |
| Claude | Pro (mensal) | R$ 110 |
| Inner AI (agregador) | Lite | a partir de R$ 49,90 |
| Tess AI (agregador) | — | a partir de R$ 75 |

Inner AI e Tess AI são concorrentes diretos: oferecem vários modelos em um só lugar.

## Estrutura sugerida

Os valores abaixo são estimativas minhas, não dados de mercado.

| Plano | Preço | O que inclui |
|---|---|---|
| Free | R$ 0 | Modelos baratos, cota diária |
| Plus | R$ 29 a 39/mês | Modelos intermediários, franquia mensal de créditos |
| Pro | R$ 79 a 99/mês | Modelos topo de linha, franquia maior |
| Recarga avulsa | pacotes | Créditos extras para quem estoura a franquia |

## Conta de sustentabilidade

- Separar cerca de 35 a 40% do preço para custo de inferência. No Plus de R$ 39, são uns R$ 14 (aproximadamente US$ 2,60) de modelo por usuário.
- O restante cobre taxa da OpenRouter (5,5%), gateway de pagamento, impostos, infraestrutura e margem.
- Em vez de contar mensagens, usar "pontos" ponderados pelo custo do modelo. Uma mensagem no modelo topo gasta bem mais do que no modelo barato.
- Quem paga e não usa a franquia inteira ajuda a cobrir os usuários pesados. Por isso a franquia precisa ter teto.

## Cobrança no Brasil

- Oferecer Pix e cartão. Pix recorrente reduz a taxa e atende quem não tem cartão internacional.
- Cobrar em reais é vantagem frente a quem cobra em dólar com IOF.

## Próximo passo possível

Montar uma planilha de unidade econômica (preço, custo por modelo, margem, ponto de equilíbrio) para simular os planos com números reais.

## Fontes

- OpenRouter, limites e modelos gratuitos: https://openrouter.ai/docs/api/reference/limits.md
- OpenRouter, FAQ de taxas: https://openrouter.ai/docs/faq
- TrueFoundry, limites de taxa da OpenRouter: https://www.truefoundry.com/blog/openrouter-pricing
- TabNews, preços de ChatGPT, Gemini e Claude no Brasil (out/2026): https://www.tabnews.com.br/PedroMilagre/quanto-custa-chatgpt-gemini-claude-e-copilot-no-brasil-out-2026-e-o-preco-da-api-por-1m-de-tokens
- Canaltech, ChatGPT Go vs Google AI Plus: https://canaltech.com.br/apps/chatgpt-go-vs-google-ai-plus-o-que-muda-entre-os-planos-baratinhos-de-ia/
- Canaltech, como assinar ChatGPT pagando mais barato (Inner AI e Tess AI): https://canaltech.com.br/inteligencia-artificial/como-assinar-chatgpt-pagando-mais-barato/
- Vini Ensina, preços em reais: https://viniensina.com.br/?p=4278
