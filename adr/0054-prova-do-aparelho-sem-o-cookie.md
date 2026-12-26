# 0054. O aparelho mantém a sessão pela chave, sem depender do cookie

- **Status:** Aceito (estende o [0015](0015-recuperacao-do-refresh.md), o [0037](0037-cadeia-curta-na-recuperacao-do-refresh.md) e o [0053](0053-prova-antes-de-encerrar-a-sessao.md))
- **Data:** 26/12/2026

## Contexto

Só "Sair" ou uma revogação encerra uma sessão. Três situações ainda tiravam da conta quem não pediu, com a chave da
própria sessão guardada no aparelho:

- o cookie sumiu, ou é um valor que o servidor não conhece: a resposta era 401 na hora;
- o cookie tem duas ou mais rotações de idade (o navegador fechou antes de gravar os novos), passou da janela ou foi
  consumido por uma recuperação: a família acabava antes de o aparelho poder provar a chave;
- a sessão nasceu sem chave (é anterior a ela, ou o armazenamento falhou na entrada) e nunca ganhava uma.

## Decisão

- **Uma prova que não usa o cookie.** `POST /auth/refresh/device/challenge` recebe a chave pública e devolve um desafio de
  uso único, com a validade do desafio do 0015. `POST /auth/refresh/device` recebe a chave, o desafio e a assinatura, e
  responde como um refresh. As duas são anônimas, exigem o cabeçalho de cliente e dividem o limite do refresh. A mensagem
  assinada é `uniover-device-refresh|v1|<chave pública>|<id>|<nonce>`: a prova de um caminho não serve no outro.
- **O que a prova faz.** Sob a trava da família, troca o fim vivo da cadeia por um token novo. Nenhum outro fica valendo:
  a cópia do cookie que alguém tenha para de funcionar. Um só lugar emite tokens (`RefreshRotation`), então os 60 dias sem
  uso, os 365 no total e a conta desativada ou pausada valem com o mesmo código.
- **O que ela nunca faz.** Uma família encerrada (saída, revogação, pausa, troca ou recuperação da senha, reuso) não tem
  token vivo e não volta. Uma recusa não encerra nada nem conta nada: chave desconhecida, família encerrada, assinatura
  errada e desafio usado ou vencido dão o mesmo 401. O desafio sai sem consultar sessão nenhuma, igual para qualquer chave.
- **Primeiro a prova, depois o fim.** Numa família com chave, `successor-used`, `window` e `chained` sem desafio nem prova
  recebem o 409 do 0053, no refresh e no pedido do desafio, dentro da mesma conta (`RefreshProofRequestLimit`). Depois do
  limite a família acaba com o motivo de sempre. Sem chave, com assinatura errada ou desafio repetido, nada muda.
- **A sessão sem chave ganha uma.** Um refresh comum que deu certo com o token vivo registra a chave que o pedido trouxe e
  diz na resposta se a aceitou (`deviceKeyAccepted`); só então o app guarda o par. Uma família com chave nunca a troca. A
  chave de uma conta não é registrada para outra: a pública não é segredo, e quem a copiasse poderia pôr a própria sessão
  no lugar da do aparelho. Se o par está em mais de uma sessão da mesma conta, vale só a mais nova.
- **O app tenta uma vez.** Antes de um 401 encerrar a sessão, e quando um 409 se repete, o aparelho prova a chave uma vez,
  sob o bloqueio entre abas. Quem nunca entrou não tem chave e não faz pedido a mais. Rede, 429 e 5xx deixam a sessão "a
  confirmar", e a tentativa seguinte começa pela prova, sem gastar outro pedido do limite.
- **Sair continua definitivo.** Com uma saída por confirmar, a prova só serve para encerrar a sessão no servidor.
  Confirmada, o par sai do aparelho. Qual par vale fica marcado à parte (`uniover.device-key`, no `localStorage`), na hora:
  o de uma sessão encerrada, ou de outra conta, não prova mais nada, mesmo que apagá-lo ou guardar o novo falhe.
- **Dá para medir.** A sessão mantida grava `refresh_recovered` com o motivo que a encerraria. O app avisa no refresh que vai
  provar a chave (`X-UniOver-Device-Proof`), e aí a linha `Session ended` de quem veio sem cookie conhecido só é escrita se a
  prova também for recusada. Esse aviso não decide acesso.
- `RefreshRecoverySeconds` em 0 desliga também esta prova.

### O que cada um consegue

| Tem                  | Entrar ou continuar na conta                              | Tirar o aparelho da conta                    | Saber se a chave existe |
| -------------------- | --------------------------------------------------------- | -------------------------------------------- | ----------------------- |
| Só um cookie         | Só enquanto ele é o vivo; a prova do aparelho o substitui | Só depois do limite de pedidos, como no 0053 | Não                     |
| Só a chave pública   | Não                                                       | Não                                          | Não                     |
| A chave (o aparelho) | Sim, se a sessão não acabou                               | Pode sair                                    | Sim, é dele             |

## Consequências

- Perder os cookies, ou voltar com um antigo, não tira mais da conta o aparelho que guarda a chave.
- Quem copiou só o cookie vivo perde o acesso na próxima vez que o aparelho renovar, em vez de as duas pontas saírem.
- A cópia de um cookie antigo leva alguns pedidos a mais para encerrar a sessão, sem receber nada, como no 0053.
- Uma tabela nova (`device_refresh_challenges`) e um índice em `refresh_device_keys.public_key`. A migration só
  acrescenta, e a versão anterior da API funciona com ela. Um desafio vencido sai da tabela no pedido seguinte.

## Alternativas consideradas

- **Reusar `refresh_recovery_challenges`:** cada desafio de lá pertence a um token e substitui o anterior da família. Quem só
  soubesse a chave pública derrubaria uma recuperação em andamento, e a rota teria de responder diferente a uma chave
  desconhecida.
- **Aceitar a prova na própria rota de refresh:** uma versão anterior da API leria a prova sem cookie como uma tentativa
  errada e encerraria a sessão.
- **Guardar o cookie também no `localStorage`:** qualquer script da página o copiaria.
- **Encerrar a família numa prova errada:** qualquer um com a chave pública tiraria a pessoa da conta.
- **Aumentar a janela ou o limite de pedidos:** adia o fim, e não ajuda quem perdeu o cookie.
