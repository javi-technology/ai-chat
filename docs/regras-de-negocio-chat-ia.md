# Regras de negócio: chat com IA via OpenRouter

Lista de pontos a definir. Cada item tem um campo **Decisão** para preencher.
Os blocos 1 a 4 afetam a arquitetura e devem ser decididos antes de codar.

---

## 1. Unidade de consumo (decidido)

- [x] O que é um crédito: tokens, dólar ou pontos abstratos?
  - **Decisão:** pontos internos, ancorados no custo real. O usuário vê "pontos"; por baixo, registra-se o custo real em USD devolvido pela OpenRouter (`usage: {include: true}`), guardado como inteiro em micro-USD. A margem é ajustada pelo fator de conversão pontos/USD, não pelo preço dos planos. Isso também absorve variação cambial (câmbio + IOF + taxa de pagamento embutidos no fator, revisão mensal).
- [x] Como pesar cada modelo (ex.: 1 ponto no modelo barato, N no topo de linha)?
  - **Decisão:** debitar o custo real após a resposta (tokens de entrada e saída vezes o preço do modelo). Na interface, agrupar os modelos em 3 ou 4 faixas (Básico, Padrão, Avançado, Premium) com custo indicativo por mensagem (ex.: ~1 / ~5 / ~20 pontos). Sem tabela manual de pesos.
- [x] Contexto longo e anexos custam mais? Como mostrar isso ao usuário?
  - **Decisão:** sim, cobrados pelo custo real. Contexto: limite por plano, com truncamento ou resumo automático acima dele; aviso na interface quando a conversa estiver longa ("continuar em novo chat economiza pontos"); prompt caching nos modelos que suportam. Anexos: limite de tamanho e quantidade por plano.
- [x] Teto de custo por mensagem, para uma requisição não estourar a franquia.
  - **Decisão:** reserva antes, acerto depois. Antes do envio, estimar o pior caso (entrada estimada + `max_tokens` de saída × preço) e reservar do saldo; após a resposta, debitar o real e devolver a diferença. `max_tokens` definido por plano. Streaming interrompido cobra só o que foi gerado. Se o saldo não cobre o pior caso, oferecer modelo mais barato ou recarga em vez de falhar.
- [x] Registro de consumo (adicionado).
  - **Decisão:** livro-razão imutável (só inserção), com tipo (franquia, recarga, consumo, estorno), valor, id da requisição, modelo, tokens, custo em USD e câmbio usado. O saldo é a soma dos lançamentos. Serve para auditoria e disputas.

## 2. Franquia e estouro

Opções avaliadas em [`opcoes-bloco-2-franquia.md`](opcoes-bloco-2-franquia.md).

- [x] Franquia mensal, diária ou as duas?
  - **Decisão:** diária no Free e mensal nos pagos, sem teto diário nos pagos. O teto mensal já limita o custo por assinante, e o pico agregado fica com o freio global (#11) e o rate limit (bloco 6). Ids: `franquia-AAAA-MM-DD_franquia` (diária, data em `America/Sao_Paulo`) e `franquia-<cicloId>_franquia` (mensal; ciclo = mês civil até existir gateway).
- [x] Créditos não usados: acumulam, expiram ou acumulam com limite?
  - **Decisão:** a franquia não acumula: expira no fim do período, no Free e nos pagos. O lançamento `franquia` soma só o que falta para completar a franquia do período, então não há lançamento de expiração nem cron. Mantém o custo máximo por usuário conhecido e o subsídio de quem usa pouco. Como a recarga não expira, `wallets/{uid}` separa `franchisePoints` e `topupPoints`, e o consumo gasta primeiro a franquia.
  - **Decisão (saldo de franquia negativo):** perdoado na renovação. Quando o custo real passa da reserva e o saldo de franquia fica negativo, o lançamento `franquia` do período seguinte completa a franquia cheia, sem descontar a dívida. O valor é limitado pela reserva do pior caso, então a perda é pequena e conhecida, e a regra mantém a fórmula de "completar até a franquia" sem caso especial.
- [x] Ao acabar a franquia: bloqueia, cai para modelo barato ou oferece recarga?
  - **Decisão:** bloqueia com alternativas (`402`, `code: 'SALDO_INSUFICIENTE'`): oferece a faixa mais barata que o saldo livre cobre e, quando houver gateway (#10), recarga ou upgrade. O assinante que zerou recebe a cota diária do Free, que só paga modelos do Free; custa no máximo ~US$ 0,32/mês por assinante e evita deixá-lo sem nada no MVP, que não tem gateway. Nunca troca de modelo sem avisar.
- [x] Recarga avulsa expira? Em quanto tempo?
  - **Decisão:** não expira e é consumida depois da franquia. É a regra mais simples no ledger (sem lotes nem job de expiração); a variação cambial já é absorvida pelo fator pontos/USD, e expirar crédito pago exigiria revisão jurídica (#12).
  - **Decisão (recarga no Free):** o Free pode comprar recarga, que só existe depois do gateway (#10). A cota diária do Free continua igual e a recarga é consumida depois dela, com o mesmo saldo separado por origem (`franchisePoints` e `topupPoints`) dos planos pagos.

## 3. Planos

- [ ] Quais modelos cada plano acessa e quem decide o catálogo?
  - **Decisão:**
- [ ] Plano anual com desconto?
  - **Decisão:**
- [ ] Teste grátis (exige cartão?)
  - **Decisão:**
- [ ] Upgrade, downgrade e proporcional no meio do ciclo.
  - **Decisão:**

## 4. Dados e privacidade

- [ ] Por quanto tempo guarda o histórico? O usuário pode apagar tudo?
  - **Decisão:**
- [ ] Usa as conversas para treino? (Provavelmente não; pode virar argumento de venda.)
  - **Decisão:**
- [ ] Política de retenção dos provedores via OpenRouter: filtrar só os que não retêm ou não treinam com os dados?
  - **Decisão:**
- [ ] LGPD: base legal, exportação e exclusão de dados, encarregado.
  - **Decisão:**

## 5. Cobrança

- [ ] Gateway (Stripe, Asaas, Mercado Pago, Pagar.me) e meios de pagamento (Pix, cartão, boleto).
  - **Decisão:**
- [ ] Falha de pagamento: carência de quantos dias antes de rebaixar a conta?
  - **Decisão:**
- [ ] Cancelamento: acesso até o fim do ciclo? Reembolso, em quais casos?
  - **Decisão:**
- [ ] Nota fiscal, regime tributário e CNPJ.
  - **Decisão:**

## 6. Abuso e limites

- [ ] Rate limit por usuário e por IP.
  - **Decisão:**
- [ ] Múltiplas contas para burlar o Free: verificação por e-mail, telefone ou outra?
  - **Decisão:**
- [ ] Uso por automação ou revenda de acesso: proibido nos termos?
  - **Decisão:**
- [ ] Moderação de conteúdo: o que bloqueia e o que só registra.
  - **Decisão:**

## 7. Funcionalidades e custo

Cada uma tem custo próprio: upload de arquivos e imagens, busca na web, geração de imagem, memória, projetos, compartilhamento de chat.

- [ ] Quais entram em qual plano?
  - **Decisão:**
- [ ] Quais consomem crédito extra?
  - **Decisão:**

## 8. Operação e risco

- [ ] Saldo da OpenRouter: alerta, recarga automática e o que acontece se zerar (todos os usuários caem juntos).
  - **Decisão:**
- [ ] Fallback quando um provedor ou modelo fica indisponível.
  - **Decisão:**
- [ ] Mudança de preço dos modelos: como repassar sem quebrar a margem.
  - **Decisão:**
- [ ] Limite de gasto diário global, como freio de emergência.
  - **Decisão:**

## 9. Jurídico

- [ ] Termos de uso, política de privacidade e política de uso aceitável.
  - **Decisão:**
- [ ] Aviso de que respostas de IA podem errar.
  - **Decisão:**
- [ ] Responsabilidade sobre o conteúdo gerado.
  - **Decisão:**
