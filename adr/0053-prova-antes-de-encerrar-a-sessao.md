# 0053. Pedir a prova do aparelho antes de encerrar a sessão

- **Status:** Aceito (altera o [0015](0015-recuperacao-do-refresh.md) para o token que volta sem desafio nem prova); o [0054](0054-prova-do-aparelho-sem-o-cookie.md) estende o pedido da prova ao sucessor já usado, à janela vencida e à cadeia
- **Data:** 25/12/2026

## Contexto

O cookie de refresh gira a cada início do app. Quando o aparelho perde o cookie novo (o app foi fechado antes de o
navegador gravá-lo em disco), o antigo volta num refresh comum, sem desafio nem prova: o app nem sabe que algo se
perdeu. Pelo [0015](0015-recuperacao-do-refresh.md) isso encerrava a sessão na hora, como `no-proof`, mesmo quando o
aparelho tinha a chave e poderia provar quem é. A pessoa saía da conta sem pedir.

## Decisão

- **Primeiro a prova, depois o fim.** Um token já girado que volta sem desafio **e** sem prova recebe 409
  `refresh-conflict` em vez de encerrar a sessão, se tudo o que não depende da assinatura já vale: a família tem chave, o
  token está na janela de recuperação e o sucessor nunca foi usado. Os aplicativos em uso já respondem a esse 409 com a
  recuperação (desafio, assinatura, refresh).
- **Nada sai com o 409.** Nem token, nem cookie, nem dado da conta. A sessão só continua para quem assina o desafio.
- **Com limite.** Cada pedido grava `refresh_proof_requested` na trilha, com a conta e o id do token. Um token recebe no
  máximo `RefreshProofRequestLimit` pedidos (padrão 3, teto 20; 0 volta à regra anterior), contados desde a rotação ou
  desde a última recuperação dele. No pedido seguinte a sessão acaba como `no-proof`. A conta usa a trilha, sem coluna
  nova, e é feita sob a trava da família: pedidos simultâneos não passam do limite.
- **O resto não muda.** Sucessor já usado, assinatura errada, desafio sem assinatura ou assinatura sem desafio, desafio
  repetido ou de outra família, janela vencida e família sem chave encerram a sessão na hora, como antes.

### O que muda para quem tem só um cookie antigo

| Situação                                           | Antes                | Agora                                    |
| -------------------------------------------------- | -------------------- | ---------------------------------------- |
| Receber token, cookie ou dado da conta             | Não                  | Não                                      |
| Apresentar o cookie sem desafio nem prova          | A sessão acaba       | 409, até o limite; depois a sessão acaba |
| Apresentar o cookie quando o sucessor já foi usado | A sessão acaba       | A sessão acaba                           |
| Mandar uma prova errada, incompleta ou repetida    | A sessão acaba       | A sessão acaba                           |
| Ficar registrado na trilha da conta                | Sim, no encerramento | Sim, em cada pedido e no encerramento    |

## Consequências

- O aparelho que perdeu o cookie novo e ainda tem a chave continua na conta.
- Um aparelho que perdeu a chave chega à tela de entrada depois do limite, e não na primeira tentativa. Não fica para
  sempre em "sessão a confirmar".
- A sessão de um cookie copiado e apresentado sem prova termina alguns pedidos depois, e não no primeiro. Nesse intervalo
  o cookie não dá acesso a nada, e cada pedido aparece na trilha como recusado.
- O limite de requisições do refresh continua valendo, e a trilha ganha no máximo `RefreshProofRequestLimit` linhas por
  token entre duas recuperações.

## Alternativas consideradas

- **Manter o encerramento imediato:** tira da conta quem tem a chave e só perdeu um cookie.
- **Pedir a prova sem limite:** um aparelho sem a chave nunca chegaria à tela de entrada.
- **Uma coluna de contagem no token:** pede migração para guardar o que a trilha já registra.
- **Um código de resposta novo:** os aplicativos já instalados não o conheceriam; o 409 eles já tratam.
