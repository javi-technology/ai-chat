# Operação: saldo da OpenRouter, alerta e saldo zerado (#133)

O saldo da OpenRouter é um só para toda a plataforma: se ele zera, o chat para
para todos ao mesmo tempo. Este documento diz como configurar o alerta, a
recarga automática e o limite da chave, e o que fazer quando o saldo acaba.

A configuração é feita à mão pelo Vinicius, na conta da OpenRouter. Nada aqui é
aplicado pelo repositório. As decisões estão no bloco 8 das
[regras de negócio](regras-de-negocio-chat-ia.md#8-operação-e-risco).

## Valores decididos

| Item | Valor | Onde fica | Situação em 26/12/2026 |
| --- | --- | --- | --- |
| Alerta de saldo | US$ 50, por e-mail | OpenRouter, Notifications | a configurar |
| Recarga automática | ligada, junto com o limite diário | OpenRouter, Credits | a configurar, depois da #132 |
| Limite diário, nível 1 | US$ 10: param o plano Free e a geração de imagem, inclusive a paga; o texto dos planos pagos continua | nosso sistema | em desenvolvimento (#132) |
| Limite diário, nível 2 | US$ 30: param todos | nosso sistema | em desenvolvimento (#132) |
| Limite da chave principal | US$ 40 por dia | OpenRouter, API Keys | a configurar, depois do PR #129 |
| Limite da chave do classificador | US$ 10 por dia (#57) | OpenRouter, API Keys | ver [guardrails](guardrails-seguranca.md) |

As duas chaves somadas gastam no máximo cerca de US$ 50 por dia. O alerta em
US$ 50 dá, portanto, cerca de um dia de folga no pior caso, desde que os dois
limites estejam configurados e nenhuma outra chave use a mesma conta.

## Configuração, nesta ordem

### 1. Alerta de saldo (pode ser feito já)

1. Abrir [Settings → Notifications](https://openrouter.ai/settings/notifications).
2. Ligar o **Low balance alert** e trocar o valor padrão (US$ 100) por **US$ 50**.
3. Escolher o e-mail que recebe o aviso. É um endereço só, então use um que
   seja lido todos os dias.
4. Salvar.

O aviso sai uma vez, quando o saldo cai abaixo de US$ 50. Ele só volta a
disparar depois que o saldo subir bem acima desse valor: uma recarga pequena,
que deixe o saldo perto de US$ 50, pode não rearmar o alerta. Este alerta só
existe por e-mail, sem Slack nem webhook ([notificações][notif]).

### 2. Limite de US$ 40 na chave principal (só depois do PR #129)

**Antes de começar**, confirme que o
[PR #129](https://github.com/javi-technology/ai-chat/pull/129) foi mergeado e
que o deploy dele terminou. Sem ele, o limite esgotado aparece para o usuário
como recusa de conteúdo, no texto e na imagem, e a equipe não recebe um log
próprio.

1. Abrir [Settings → API Keys](https://openrouter.ai/settings/keys) e entrar na
   chave usada em `OPENROUTER_API_KEY`. Editar a chave existente; criar outra
   exigiria trocar o segredo e publicar de novo.
2. Definir o limite de crédito em **US$ 40**, com renovação **diária**.
3. Salvar e conferir que a chave do classificador
   (`OPENROUTER_SAFETY_API_KEY`) segue com o limite próprio de US$ 10 por dia.

O limite da chave renova à meia-noite UTC, **21h em Brasília**
([limites][limits]). Os limites de US$ 10 e US$ 30 seguem o dia de Brasília.
Como os dois dias não coincidem, a chave pode parar o chat antes de o nível 2
ser atingido, se houver muito gasto dos dois lados da meia-noite de Brasília.

O aviso por e-mail do limite da chave só existe nos planos Business e
Enterprise da OpenRouter ([notificações][notif]). Sem ele, o sinal é o log
`openrouter.spend_limit_reached`.

### 3. Recarga automática (junto com o limite diário)

Ligar só quando o limite diário da #132 estiver no ar: é ele que impede um erro
nosso de gastar o cartão sem parar. Até lá, a recarga é manual, ao receber o
alerta.

1. Abrir [Settings → Credits](https://openrouter.ai/settings/credits) e conferir
   o cartão. A recarga automática exige um meio de pagamento que aceite cobrança
   sem a presença do titular ([FAQ][faq]).
2. Ligar a recarga automática (*auto top-up*) e preencher:

   | Campo | Valor |
   | --- | --- |
   | Saldo que dispara a recarga | a decidir pelo Vinicius; mínimo **a confirmar na tela da OpenRouter** |
   | Valor de cada recarga | a decidir pelo Vinicius; mínimo **a confirmar na tela da OpenRouter** |
   | Teto de recargas por dia ou mês | **a confirmar na tela da OpenRouter** se existe |

3. Salvar e anotar nesta tabela, por PR, os valores escolhidos e os mínimos
   vistos na tela.

**Sugestão, ainda não decidida:** disparar a recarga acima de US$ 50, por
exemplo em US$ 75. Assim o saldo normalmente não chega ao alerta, e receber o
e-mail significa que a recarga falhou. Com o disparo abaixo de US$ 50, o e-mail
chega antes de cada recarga e vira rotina.

Cada compra no cartão tem taxa de 5,5% (mínimo de US$ 0,80), somada ao valor
comprado. O saldo não usado pode expirar um ano depois da compra, e o reembolso
só pode ser pedido nas primeiras 24 horas ([FAQ][faq]).

## Como o sistema se comporta

| Situação | O que o usuário vê | Log (nível `error`) | Quando volta |
| --- | --- | --- | --- |
| Saldo zerado (`402`) | "O chat está indisponível no momento. Tente de novo em alguns minutos." (`503 SERVICE_UNAVAILABLE`) | `openrouter.out_of_credits` | quando o crédito entra na conta |
| Limite da chave esgotado (`402` ou `403`), com o PR #129 | a mesma mensagem | `openrouter.spend_limit_reached`, `limitSource: openrouter_key_limit` | 21h de Brasília, ou ao subir o limite |
| Limite da chave esgotado por `403`, **sem** o PR #129 | no texto, "Sua mensagem foi bloqueada pela moderação do provedor. Reformule e tente de novo." (`CONTENT_BLOCKED`); na geração de imagem, "Não foi possível gerar esta imagem. Tente descrever de outro jeito. Nada foi cobrado." (`IMAGE_NOT_GENERATED`) | nenhum próprio | idem |
| Nível 1, US$ 10 (#132, ainda não no ar) | aviso na tela para o plano Free e para a geração de imagem, inclusive a paga; o texto dos planos pagos continua | a definir na #132 | meia-noite de Brasília |
| Nível 2, US$ 30 (#132, ainda não no ar) | aviso na tela para todos | a definir na #132 | meia-noite de Brasília |

As mensagens da tabela são as da tela: nos erros 5xx, a API manda um texto
genérico e a interface escolhe o seu pelo `code`. Na geração de imagem, o
`SERVICE_UNAVAILABLE` da OpenRouter chega depois que a geração começou e aparece
com a mesma mensagem do texto. A tela não acrescenta "Nada foi cobrado." nesse
caso, embora nada seja cobrado; ela só acrescenta o aviso nas falhas anteriores
ao início da geração, como a do classificador (abaixo).

Com o saldo zerado:

- **O usuário não é cobrado.** No texto, a reserva de pontos é liberada, a
  mensagem não é gravada e volta ao campo de digitação. Na imagem, a reserva ou
  a imagem grátis do dia é devolvida.
- **O classificador de segurança também para**, porque usa a mesma conta. As
  mensagens marcadas pelo gatilho e todos os pedidos de imagem falham antes de
  chegar ao modelo, com `503 SAFETY_UNAVAILABLE`: "Não foi possível verificar
  esta mensagem agora. Tente de novo em alguns minutos.", seguido de "Nada foi
  cobrado." na imagem. Nada passa sem verificação.
- **Trocar de modelo não ajuda**: o saldo é o mesmo para todos.
- **Login, histórico, saldo de pontos e pagamentos seguem funcionando.** Os
  pagamentos pela Stripe não abastecem a OpenRouter.
- **Não há retomada manual.** O sistema tenta a OpenRouter a cada envio; assim
  que o crédito entra, o próximo envio já funciona, sem deploy.

O `402` pode aparecer **antes de o saldo chegar a zero**. Com saldo baixo, a
OpenRouter limita a soma dos pedidos em andamento a uma fração do saldo e recusa
o que passar disso ([limites][limits]). O log é o mesmo
`openrouter.out_of_credits`. Falhas intermitentes com saldo positivo e baixo
indicam esse caso, e recarregar também o resolve.

## Procedimento: o chat parou

### 1. Confirmar a causa

No Google Cloud, projeto `aichat-a7bbe`, em Logging → Logs Explorer:

```
jsonPayload.message:"openrouter.out_of_credits" OR
jsonPayload.message:"openrouter.spend_limit_reached"
```

Use `:` (contém), e não `=`: nos logs de erro a mensagem vem com texto em volta.
Depois, confira o saldo em
[Settings → Credits](https://openrouter.ai/settings/credits).

| O que apareceu | Ir para |
| --- | --- |
| `out_of_credits` e saldo zerado, negativo ou baixo | passo 2 |
| `spend_limit_reached` | passo 3 |
| Nenhum dos dois | não é saldo: ver `openrouter.upstream_error` e o status da OpenRouter |

### 2. Saldo zerado

1. **Olhar o gasto antes de recarregar**, na página
   [Activity](https://openrouter.ai/activity), por modelo e por chave. Se for
   gasto anormal, siga primeiro o passo 4.
2. **Recarregar à mão** em
   [Settings → Credits](https://openrouter.ai/settings/credits), com valor que
   deixe o saldo bem acima de US$ 50, para rearmar o alerta. Se o saldo estiver
   negativo, a compra precisa cobrir o negativo.
3. **Esperar o crédito entrar.** A OpenRouter informa que pode levar até uma
   hora. Passado esse prazo, veja se houve cobrança: sem cobrança, o cartão
   provavelmente foi recusado, e o caminho é outro cartão; com cobrança e sem
   crédito, escreva para `support@openrouter.ai` com os dados da compra
   ([FAQ][faq]). Não repita a compra antes de conferir.
4. **Se a recarga automática estava ligada, descobrir por que falhou**: cartão
   vencido ou recusado, cartão removido, ou valor de disparo baixo demais para
   o ritmo de gasto.

### 3. Limite da chave atingido

1. Conferir o gasto por modelo e por chave em
   [Activity](https://openrouter.ai/activity).
2. **Gasto anormal:** manter o limite e seguir o passo 4.
3. **Uso legítimo:** esperar a renovação, às 21h de Brasília, ou o Vinicius
   decidir subir o limite na página da chave. Se subir, registrar o motivo e
   rever também os limites de US$ 10 e US$ 30 e o alerta de US$ 50.

Se o `limitSource` for `openrouter_workspace_budget` ou
`openrouter_guardrail_budget`, o limite atingido não é o da chave, e sim um
orçamento do workspace ou de um guardrail na OpenRouter. Não prevemos nenhum dos
dois: descubra quem o criou antes de mudar.

### 4. Gasto anormal

1. Desligar a recarga automática, para o prejuízo não passar do saldo atual.
2. Se o gasto continuar, desativar a chave em
   [Settings → API Keys](https://openrouter.ai/settings/keys). Isso para o chat
   para todos, mas é reversível; **apagar a chave não é**
   ([auditoria de chaves][audit]).
3. Se houver suspeita de vazamento, criar outra chave com o mesmo limite de
   US$ 40 por dia, gravar em `OPENROUTER_API_KEY` no Secret Manager e publicar
   de novo as Functions, que fixam a versão do segredo no deploy.
4. Só recarregar e religar a recarga automática depois de achar a causa.

### 5. Confirmar a volta e registrar

1. Enviar uma mensagem de texto no javi-chat e receber a resposta.
2. Conferir que os logs do passo 1 pararam de aparecer.
3. Registrar numa issue: início e fim da parada, causa, valor recarregado e o
   que muda para não repetir. Sem dados de cartão, chave ou usuário.

## Revisão

Rever os valores depois de 30 dias de uso, com o gasto real em mãos. Se os
limites diários mudarem, o alerta de saldo precisa continuar cobrindo pelo menos
um dia das duas chaves somadas.

## Fontes

Documentação pública da OpenRouter, consultada em 26/12/2026:

- [Notificações][notif]: alerta de saldo baixo, valor padrão, destino e planos.
- [Limites][limits]: `402` e `403`, `limit_source`, limite por chave, horário de
  renovação e orçamento de pedidos em andamento.
- [FAQ][faq]: taxas, recarga automática, prazo do crédito, validade e reembolso.
- [Termos de uso](https://openrouter.ai/terms), seção 4.2: recarga automática
  (*Auto Recharge*) e expiração do crédito.
- [Auditoria de chaves][audit]: desativar é reversível, apagar não.

Nenhuma delas informa os valores mínimos da recarga automática; por isso estão
marcados como "a confirmar na tela da OpenRouter".

No repositório: `functions/src/openrouter/chat.ts` (`upstreamError`),
`functions/src/chat/send-message.ts`, `functions/src/chat/generate-image.ts`,
[guardrails](guardrails-seguranca.md) e as issues #11, #129 (PR), #131 e #132.

[notif]: https://openrouter.ai/docs/guides/features/notifications.md
[limits]: https://openrouter.ai/docs/api_reference/limits.md
[faq]: https://openrouter.ai/docs/faq.md
[audit]: https://openrouter.ai/docs/cookbook/administration/api-key-audit.md
