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
| Limite diário, nível 1 | US$ 10: param só a franquia grátis do Free e a imagem grátis; quem usa pontos pagos continua, inclusive conta do plano Free com saldo pago | nosso sistema | no código, com a #132 ([limite diário](limite-diario-de-gasto.md)) |
| Limite diário, nível 2 | US$ 30: param todos | nosso sistema | no código, com a #132 ([limite diário](limite-diario-de-gasto.md)) |
| Limite da chave principal | US$ 40 por dia | OpenRouter, API Keys | a configurar; já liberado pelo deploy do PR #129 |
| Limite da chave do classificador | US$ 10 por dia (#57) | OpenRouter, API Keys | ver [guardrails](guardrails-seguranca.md) |

As duas chaves, a principal (chat e imagem) e a do classificador, são da **mesma
conta** da OpenRouter (confirmado pelo Vinicius em 26/12/2026). O saldo, o alerta
e a recarga são os mesmos para as duas; só o limite diário é de cada chave.

Juntas, elas gastam até cerca de US$ 50 por dia, e o alerta em US$ 50 dá perto de
um dia para agir. É uma estimativa, não uma garantia: depende de os dois limites
estarem configurados e de nenhuma outra chave gastar na mesma conta.

## Configuração, nesta ordem

### 1. Alerta de saldo (pode ser feito já)

1. Abrir [Settings → Notifications](https://openrouter.ai/settings/notifications).
2. Ligar o **Low balance alert** e trocar o valor padrão (US$ 100) por **US$ 50**.
3. Escolher o e-mail que recebe o aviso. É um endereço só, então use um que
   seja lido todos os dias.
4. Salvar.

O que a documentação da OpenRouter confirma e o que não confirma
([notificações][notif]):

| Ponto | Situação |
| --- | --- |
| Saldo da conta abaixo de US$ 50 | coberto. O alerta é da conta inteira, então vale para o gasto das duas chaves |
| Limite de uma chave (US$ 40 ou US$ 10) esgotado | não coberto: a chave para mesmo com saldo na conta. O alerta de limite por chave é outro, só nos planos Business e Enterprise |
| Prazo entre a queda do saldo e o e-mail | **não informado**. Pode haver atraso, e um gasto rápido pode zerar o saldo antes de alguém ler o aviso |
| Novo aviso com o saldo ainda baixo | não conte com ele. O alerta só rearma depois que o saldo sobe bem acima de US$ 50; quanto acima, a documentação não diz |
| Falha da recarga automática | aviso próprio **não informado** |
| Outros canais | não há: este alerta é só por e-mail, para um endereço, sem Slack nem webhook |

O alerta, portanto, não substitui conferir o saldo nem os logs do procedimento
abaixo.

### 2. Limite de US$ 40 na chave principal (só depois do deploy do PR #129)

O deploy do [PR #129](https://github.com/javi-technology/ai-chat/pull/129)
(`feeb17f`) terminou em 26/12/2026, então o limite já pode ser configurado. Sem
ele no ar, por exemplo depois de voltar a uma versão anterior, o limite esgotado
pode aparecer para o usuário como recusa de conteúdo, no texto e na imagem, sem
log próprio para a equipe.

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
alerta. A recarga é da conta, então uma só abastece as duas chaves.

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
e-mail indica que a recarga falhou ou não acompanhou o gasto. Com o disparo abaixo de US$ 50, o e-mail
chega antes de cada recarga e vira rotina.

Cada compra no cartão tem taxa de 5,5% (mínimo de US$ 0,80), somada ao valor
comprado. O saldo não usado pode expirar um ano depois da compra, e o reembolso
só pode ser pedido nas primeiras 24 horas ([FAQ][faq]).

## Como o sistema se comporta

O formato do erro depende do momento. **Antes do `start`** do stream, a API
responde com o status HTTP do erro. **Depois do `start`**, a resposta já é
`HTTP 200`, e a falha chega como um evento `error` no SSE, com o mesmo `code`.

| O que falhou | Quando | Resposta | O que a tela mostra | Log |
| --- | --- | --- | --- | --- |
| Texto, chave principal sem saldo (`402`) | antes do `start` | `503 SERVICE_UNAVAILABLE` | "O chat está indisponível no momento. Tente de novo em alguns minutos." | `openrouter.out_of_credits` |
| Imagem, chave principal sem saldo (`402`) | depois do `start` | `200` + evento `SERVICE_UNAVAILABLE` | a mesma mensagem | `openrouter.out_of_credits` |
| Classificador na entrada (texto marcado e toda geração de imagem) | antes do `start` | `503 SAFETY_UNAVAILABLE` | "Não foi possível verificar esta mensagem agora. Tente de novo em alguns minutos."; na imagem, também "Nada foi cobrado." | `safety.classifier_http_error`, com `status` |
| Classificador na saída (resposta marcada ou mensagem com imagem anexada) | depois do `start` | `200` + evento `SAFETY_UNAVAILABLE` | "Não foi possível verificar esta mensagem agora. Tente de novo em alguns minutos." | `safety.classifier_http_error`, com `status` |

O limite da chave esgotado segue os mesmos caminhos:

| Chave | Com o PR #129 no ar | Antes do deploy do PR #129 | Quando volta |
| --- | --- | --- | --- |
| Principal, `402` ou `403` | `SERVICE_UNAVAILABLE`, como na tabela acima, com o log `openrouter.spend_limit_reached` e `limitSource: openrouter_key_limit` | `402`: igual ao saldo zerado. `403`: no texto, `422 CONTENT_BLOCKED`, "Sua mensagem foi bloqueada pela moderação do provedor. Reformule e tente de novo."; na imagem, `200` + evento `IMAGE_NOT_GENERATED`, "Não foi possível gerar esta imagem. Tente descrever de outro jeito. Nada foi cobrado."; sem log próprio | 21h de Brasília, ou ao subir o limite |
| Classificador, `402` ou `403` | `SAFETY_UNAVAILABLE`, como na tabela acima | igual | 21h de Brasília |

Os [limites diários do nosso sistema](limite-diario-de-gasto.md) (#132) recusam o
envio com `429 SERVICE_PAUSED`, antes de reservar ou cobrar, e avisam a equipe pelo
log `spend.limit_alert` (`day`, `level` e `thresholdPercent`; 50% e 80% como aviso,
100% como erro). Os valores ficam em `config/spendLimits` (`level1Usd`,
`level2Usd`, `alertPercents`), opcional e sem deploy; ausente ou inválido, valem os
padrões do código, e o inválido gera o log `spend.config_default`. Os dois níveis
renovam à meia-noite de Brasília:

- **Nível 1, US$ 10:** param só a franquia grátis do Free e a imagem grátis.
  Quem usa pontos pagos continua no texto e na imagem até o nível 2, inclusive
  uma conta do plano Free com saldo de pontos pagos.
- **Nível 2, US$ 30:** param todos.

Os limites do nosso sistema **não substituem** o limite da chave na OpenRouter, e o
tratamento do `limit_source` da #129 precisa continuar reconhecido. A lista fica em
`functions/src/openrouter/error-vocabulary.ts`; a decisão, em `upstreamError`
(`functions/src/openrouter/chat.ts`), a mesma no texto e na imagem. Valor de
`limit_source` fora da lista vira `other`. O que o código faz hoje:

| Status | `limit_source` | Resposta | Log |
| --- | --- | --- | --- |
| `402` | `openrouter_in_flight_budget` | `SERVICE_BUSY` | `openrouter.in_flight_budget` |
| `402` ou `403` | `openrouter_key_limit`, `openrouter_workspace_budget` ou `openrouter_guardrail_budget` | `SERVICE_UNAVAILABLE` | `openrouter.spend_limit_reached` |
| `403` | qualquer outro: ausente, `openrouter_credits`, `openrouter_in_flight_budget` ou desconhecido | `422 CONTENT_BLOCKED` no texto; na imagem, `IMAGE_NOT_GENERATED` | nenhum próprio |
| `402` | qualquer outro: ausente, `openrouter_credits` ou desconhecido | `SERVICE_UNAVAILABLE` | `openrouter.out_of_credits` |

Só o `403` sem um `limit_source` de limite de gasto vira `CONTENT_BLOCKED`; o `402`
nunca vira. Se a OpenRouter renomear um desses valores, ou se o tratamento for
removido, o limite esgotado em `403` volta a aparecer para o usuário como recusa de
conteúdo, sem log próprio, e o em `402` passa a ser registrado como saldo zerado
(`openrouter.out_of_credits`). Ao mexer nesses arquivos, confira os valores na
[documentação de limites][limits].

Nos erros 5xx, a API manda um texto genérico e a interface escolhe o seu pelo
`code`. Na imagem, a tela acrescenta "Nada foi cobrado." às falhas anteriores ao
`start`; no `SERVICE_UNAVAILABLE`, que vem depois, ela não acrescenta, embora
nada seja cobrado.

Com o saldo zerado:

- **Recusa da chave principal não cobra o usuário.** No texto, a reserva de
  pontos é liberada, a mensagem não é gravada e volta ao campo de digitação. Na
  imagem, a reserva ou a imagem grátis do dia é devolvida.
- **Falha do classificador na entrada também não cobra**: acontece antes da
  reserva.
- **Falha do classificador na saída cobra a resposta retida.** Ela já foi gerada
  e paga à OpenRouter, então vale a regra normal de cobrança, embora o usuário
  não a receba ([guardrails](guardrails-seguranca.md)). Pode acontecer se o saldo
  acabar entre a geração e a verificação, ou se só a chave do classificador
  estiver parada.
- **O classificador também para**, porque a chave dele usa o mesmo saldo. Param as
  mensagens marcadas pelo gatilho e todos os pedidos de geração de imagem. Nada
  passa sem a verificação exigida.
- **Trocar de modelo não ajuda**, nem o modelo reserva da #131: o saldo é o mesmo
  para todos.
- **Login, histórico, saldo de pontos e pagamentos seguem funcionando.** Os
  pagamentos pela Stripe não abastecem a OpenRouter.
- **Não há retomada manual.** O sistema tenta a OpenRouter a cada envio; assim
  que o crédito entra, o envio volta a funcionar, sem deploy. A exceção são os
  contadores do classificador, que não zeram com a recarga (passo 5).

Nem todo `402` da chave principal é saldo zerado. Com saldo baixo, a OpenRouter
limita a soma dos pedidos em andamento a uma fração do saldo e recusa o que
passar disso ([limites][limits]). Desde a #131, esse caso tem erro e log
próprios: `SERVICE_BUSY`, com "O chat está com muitos pedidos agora. Espere alguns
segundos e tente de novo.", e o log `openrouter.in_flight_budget`. No texto é
`503`; na imagem, `200` + evento. Não cobra e passa sozinho, mas, se repetir,
indica saldo baixo: recarregar aumenta essa folga. Já um pedido único, caro
demais para o saldo que resta, conta como falta de crédito
(`openrouter.out_of_credits`), mesmo com saldo positivo.

## Procedimento: o chat parou

### 1. Confirmar a causa

São duas chaves, com sinais diferentes: a principal (`OPENROUTER_API_KEY`) e a do
classificador (`OPENROUTER_SAFETY_API_KEY`). No Google Cloud, projeto
`aichat-a7bbe`, em Logging → Logs Explorer, procure estes eventos:

```
jsonPayload.message:"openrouter.out_of_credits" OR
jsonPayload.message:"openrouter.spend_limit_reached" OR
jsonPayload.message:"openrouter.in_flight_budget" OR
jsonPayload.message:"safety.classifier_http_error" OR
jsonPayload.message:"spend.limit_alert"
```

Use `:` (contém), e não `=`: nos logs de erro a mensagem vem com texto em volta.
Não filtre por `severity=ERROR`: `openrouter.in_flight_budget` e
`safety.classifier_http_error` são `WARNING`.
Depois, confira o saldo em
[Settings → Credits](https://openrouter.ai/settings/credits).

| O que apareceu | Ir para |
| --- | --- |
| `openrouter.out_of_credits` e saldo zerado, negativo ou baixo | passo 2 |
| `openrouter.spend_limit_reached` | passo 3, chave principal |
| `spend.limit_alert` com `thresholdPercent` 100 (o usuário vê `429 SERVICE_PAUSED`) | não é a OpenRouter: é o nosso limite diário; ver [limite diário de gasto](limite-diario-de-gasto.md), que diz como liberar antes da meia-noite em `config/spendLimits` |
| `openrouter.in_flight_budget` | isolado, passa sozinho; repetido, conferir o saldo e, se estiver baixo, passo 2 |
| `safety.classifier_http_error` com `status` `402` ou `403`, **mesmo sozinho** | conferir a chave do classificador, abaixo |
| `safety.classifier_http_error` com outro `status` | não indica saldo: ver o status da OpenRouter e do Amazon Bedrock |
| Nenhum deles | saldo e limites são improváveis: ver `openrouter.upstream_error`, `safety.global_budget_exhausted` e o status da OpenRouter |

**Só o classificador falhando não descarta saldo zerado.** Com pouco tráfego, um
pedido de imagem ou uma mensagem marcada pode ser o primeiro a bater no saldo, e
ele para antes de chegar à chave principal. O log só traz o `status`, sem dizer
qual limite recusou; a resposta está nas telas da OpenRouter:

1. Em [Settings → Credits](https://openrouter.ai/settings/credits): saldo
   zerado, negativo ou baixo → passo 2. O saldo é o mesmo das duas chaves.
2. Com saldo, em [Settings → API Keys](https://openrouter.ai/settings/keys), na
   chave do classificador: limite de US$ 10 esgotado → passo 3.
3. Com saldo e limite livres: um `402` isolado pode ser o orçamento de pedidos em
   andamento, que passa sozinho. Já o `403` não é falta de saldo; conferir se a
   chave está ativa e se há orçamento de workspace ou guardrail esgotado.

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

1. Identificar a chave: `openrouter.spend_limit_reached` é a principal (US$ 40);
   `safety.classifier_http_error` é a do classificador (US$ 10).
2. Conferir o gasto por modelo e por chave em
   [Activity](https://openrouter.ai/activity).
3. **Gasto anormal:** manter o limite e seguir o passo 4.
4. **Uso legítimo da chave principal:** esperar a renovação, às 21h de Brasília,
   ou o Vinicius decidir subir o limite na página da chave. Se subir, registrar
   o motivo e rever também os limites de US$ 10 e US$ 30 e o alerta de US$ 50.
5. **Uso legítimo da chave do classificador:** esperar a renovação, às 21h de
   Brasília. O teto de US$ 10 também está no código e em `config/safety`; subir
   só o limite da chave não aumenta o teto e exige nova decisão (#57).

Se o `limitSource` for `openrouter_workspace_budget` ou
`openrouter_guardrail_budget`, o limite atingido não é o da chave, e sim um
orçamento do workspace ou de um guardrail na OpenRouter. Não prevemos nenhum dos
dois: descubra quem o criou antes de mudar.

### 4. Gasto anormal

1. Desligar a recarga automática, para o prejuízo não passar do saldo atual.
2. Na página [Activity](https://openrouter.ai/activity), ver **qual chave** está
   gastando.
3. Se o gasto continuar, desativar só essa chave em
   [Settings → API Keys](https://openrouter.ai/settings/keys). Desativar é
   reversível; **apagar não é** ([auditoria de chaves][audit]).
   - **Principal:** param o texto e a geração de imagem para todos.
   - **Classificador:** param a geração de imagem e as mensagens que exigem
     verificação; o resto do texto continua.
4. Se houver suspeita de vazamento, trocar a chave afetada (abaixo).
5. Só recarregar e religar a recarga automática depois de achar a causa.

#### Trocar a chave afetada

| | Principal | Classificador |
| --- | --- | --- |
| Segredo no Secret Manager (`aichat-a7bbe`) | `OPENROUTER_API_KEY` | `OPENROUTER_SAFETY_API_KEY` |
| Limite da chave nova | US$ 40 por dia, **só com o PR #129 no ar** | US$ 10 por dia, igual ao `providerKeyDailyLimitUsd` de `config/safety` |
| Functions que usam | `api` e `reconcileReservations` | `api` |

O valor da chave nunca vai para chat, issue, PR, log, captura de tela, arquivo ou
argumento de comando.

1. Com vazamento confirmado, desativar a chave antiga já, mesmo parando o
   serviço. Só com suspeita e sem gasto anormal, dá para desativá-la só no
   item 5 desta lista e evitar a parada.
2. Criar a chave nova na OpenRouter, na mesma conta, com o limite da tabela.
3. Gravar o valor como **nova versão** do segredo afetado, pelo console do Secret
   Manager ou pelo comando interativo, que pede o valor sem recebê-lo como
   argumento:

   ```sh
   npx --no-install firebase functions:secrets:set <NOME_DO_SEGREDO> --project aichat-a7bbe
   ```

   Se o comando oferecer republicar as Functions, responda **não**: a publicação
   sai pela pipeline.
4. **Publicar de novo as Functions.** Gravar o segredo não basta: cada Function
   fica presa à versão que existia no deploy dela. Em Actions, na última execução
   de `CI/CD` da `main`, refazer o job `Deploy to Firebase` e aprová-lo no
   environment `production`. O job só publica se aquele commit ainda for a ponta
   da `main`, e usa artefatos guardados por 30 dias. Fora disso, é preciso um
   novo push na `main`, por PR.
5. Conferir a volta (passo 5 do procedimento) e, na Activity, que o gasto já
   aparece na chave nova. Só então desativar a chave antiga, se ainda estiver
   ativa, e a versão antiga do segredo. Apagar fica para depois, sem pressa.

### 5. Confirmar a volta e registrar

1. Enviar uma mensagem de texto no javi-chat e receber a resposta. Isso confere a
   chave principal.
2. Gerar uma imagem. O pedido sempre passa pelo classificador, então confere as
   duas chaves; tem custo, como qualquer imagem.
3. Conferir que os logs do passo 1 pararam de aparecer.
4. Se o saldo voltou e o classificador ainda recusa, ver os contadores dele, que
   a recarga não zera ([guardrails](guardrails-seguranca.md)). Cada falha conta no
   limite de recusas do usuário (5 em 10 minutos ou 20 no dia,
   `429 TOO_MANY_REFUSALS`) e entra pelo pior caso nos tetos diários de segurança
   (`429 SAFETY_DAILY_LIMIT` por usuário; `safety.global_budget_exhausted` para
   todos), que renovam à meia-noite de Brasília.
5. Registrar numa issue: início e fim da parada, causa, valor recarregado e o
   que muda para não repetir. Sem dados de cartão, chave ou usuário.

## Revisão

Rever os valores depois de 30 dias de uso, com o gasto real em mãos. Se os
limites diários mudarem, o alerta de saldo precisa continuar cobrindo pelo menos
um dia das duas chaves somadas.

## Fontes

Documentação pública da OpenRouter, consultada em 26/12/2026:

- [Notificações][notif]: alerta de saldo baixo, valor padrão, destino e planos.
  Não informa o prazo de envio nem um aviso para falha da recarga.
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
`functions/src/safety/classifier.ts`, `functions/src/safety/guard.ts`,
`functions/src/errors.ts`, `functions/src/index.ts` (segredos), `.github/workflows/ci-cd.yml` (deploy),
[guardrails](guardrails-seguranca.md) e as issues #11, #129 (PR), #131 e #132.

[notif]: https://openrouter.ai/docs/guides/features/notifications.md
[limits]: https://openrouter.ai/docs/api_reference/limits.md
[faq]: https://openrouter.ai/docs/faq.md
[audit]: https://openrouter.ai/docs/cookbook/administration/api-key-audit.md
