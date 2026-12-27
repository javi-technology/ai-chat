# Limite diário global de gasto (#132)

Freio de emergência do bloco 8: um pico de uso ou um abuso não pode esgotar o
saldo da OpenRouter, que é um só para toda a plataforma.

## Regra

O dia é o de Brasília. Os dois limites renovam à meia-noite.

| Nível | Gasto do dia | O que para                                                                                       |
| ----- | ------------ | ------------------------------------------------------------------------------------------------ |
| 1     | US$ 10       | o uso grátis do Free: a franquia do dia e a imagem grátis. O saldo pago segue, em qualquer plano |
| 2     | US$ 30       | todos os planos                                                                                  |

O texto e a imagem dos planos pagos continuam até o nível 2.

No nível 1, a conta do plano Free depende do saldo pago, que é a recarga mais os
pacotes que sobraram de um plano pago:

- **Com saldo pago**, ela é atendida até o nível 2 e paga só com ele. A franquia
  do dia não é usada, nem para completar, e toda imagem é cobrada: as grátis do
  dia ficam guardadas, e a tela não mostra a contagem delas (#151). Quando o saldo pago não cobre a mensagem, a resposta é o
  `402`, que diz que o saldo pago não cobre a mensagem (`paidOnly: true`).
- **Sem saldo pago**, ela para até a meia-noite. Um resto que não paga nem a
  menor mensagem no modelo mais barato do Free conta como sem saldo.

A reserva feita assim leva a marca `paidOnly`, e o acerto a respeita também
quando o custo só chega na reconciliação.

O assinante que zerou o saldo e usa a cota diária do Free conta como plano pago
e segue até o nível 2.

## Configuração (`config/spendLimits`)

O documento é **opcional** e muda os valores sem deploy, na requisição seguinte:

| Campo           | Tipo                                  | Padrão          |
| --------------- | ------------------------------------- | --------------- |
| `level1Usd`     | número > 0, no máximo o `level2Usd`   | `10`            |
| `level2Usd`     | número > 0                            | `30`            |
| `alertPercents` | lista de inteiros de 1 a 100 opcional | `[50, 80, 100]` |

Ausente, valem os padrões do código. Inválido, também, com o log
`spend.config_default`: um erro de digitação nunca deixa o sistema sem limite.
Para liberar o serviço antes da meia-noite, suba o valor do nível.

## O que é contado

O contador soma o gasto da chave principal, em nano-USD, em
`globalSpend/{dia}_{0..9}`. São dez partes, e cada soma vai a uma delas
sorteada, para os acertos não disputarem um documento só. O TTL apaga os
documentos 35 dias depois, pelo `expiresAt`.

| Situação                                                                        | O que entra                                                            |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Mensagem ou imagem paga acertada                                                | o custo real inteiro, com a parte absorvida e mesmo se houve estorno   |
| Interrompida (`pending_cost`)                                                   | o pior caso; a reconciliação o troca pelo custo real                   |
| Imagem grátis do dia                                                            | o custo real                                                           |
| Resposta de imagem sem dado de custo, ou que passou do prazo de 120 s              | o pior caso, porque o provedor pode ter cobrado                        |
| Erro da OpenRouter antes de gerar, ou texto interrompido sem `generationId`     | nada: segue a cobrança, que também libera a reserva                    |
| Classificador de segurança                                                      | nada: tem chave e teto próprios ([guardrails](guardrails-seguranca.md)) |

O custo conta no dia em que a mensagem **começou**, mesmo que chegue depois da
meia-noite.

## O limite pode ser ultrapassado um pouco

O corte é conferido no começo de cada envio, e o gasto só entra no acerto. As
mensagens que já estavam em andamento terminam e são entregues, então o total
do dia passa do limite pelo custo delas. Se a instância cair no meio de uma
mensagem, o custo dela só entra na reconciliação das 04:00. O limite de US$ 40
por dia na chave da OpenRouter é a barreira seguinte.

## O que o usuário vê

O envio recusado responde `429 SERVICE_PAUSED`, com `scope` (`free` ou `all`),
`resumesAt` e `Retry-After`. A recusa vem antes da franquia, da imagem grátis,
do classificador e da reserva: nada é gravado, reservado nem cobrado.

O `GET /catalog` traz a mesma informação em `pause`. A tela mostra uma faixa no
compositor dizendo que o serviço volta à meia-noite de Brasília, deixa o
Enviar indisponível e mantém o texto no campo. Na hora da volta, ou quando o usuário retorna
à aba, ela confere de novo sozinha.

Para a conta Free com saldo pago, a pausa vem com `paidBalance: true` e é só um
aviso:

- **Faixa:** diz que a franquia parou e que o saldo pago continua. O Enviar segue
  habilitado. A página aberta antes do corte recebe a mesma pausa no `start` do
  primeiro envio.
- **Página aberta antes do corte:** a primeira mensagem de texto sai do saldo pago
  sem aviso prévio. A resposta traz, abaixo do texto, que foi cobrada do saldo
  pago e por quê. As seguintes não repetem, porque a faixa já está à vista.
- **Imagem:** o botão mostra o custo real. O pedido leva `announcedFree`, que diz
  se a tela a anunciou como grátis. Se anunciou, a API recusa com
  `429 SERVICE_PAUSED` em vez de cobrar; a descrição volta ao campo, e gerar de
  novo, com o custo à vista, é a escolha do usuário. Pedido sem o campo é
  recusado enquanto restar alguma das 5 grátis do dia (#151).

Em qualquer pausa, o saldo mostrado a uma conta Free não inclui a franquia parada.

## Avisos

Ao alcançar 50%, 80% e 100% de cada nível, o log recebe `spend.limit_alert`,
com `day`, `level` e `thresholdPercent`, uma vez por dia cada: 50% e 80% como
aviso, 100% como erro. Eles saem na primeira leitura do catálogo ou envio depois
de o gasto chegar lá. Para receber por e-mail, crie no Google Cloud um alerta
sobre este filtro:

```
jsonPayload.message:"spend.limit_alert"
```

## Colocar em produção

1. Fazer o deploy pelo CI/CD. Não há função agendada nova; o TTL de
   `globalSpend` vai junto com os índices do Firestore.
2. Se quiser valores diferentes dos padrões, criar `config/spendLimits`.
3. Só depois, ligar a recarga automática da OpenRouter (Vinicius).
