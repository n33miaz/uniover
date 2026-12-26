# 0051. Administração de pessoas e tempo de uso

- **Status:** Proposto
- **Data:** 25/12/2026

## Contexto

Só o dono convida, muda permissões, pausa, remove e acompanha o uso das pessoas. Ele quer passar isso a outra conta de
confiança, que também vai limitar o tempo de uso da TV e do PC. As contas têm dois papéis, `owner` e `guest`, e o papel
viaja no token. As permissões vêm do banco, de um catálogo fechado (`AccessPermissions`) que o banco confere, que o
convite oferece e que a tela de Pessoas devolve inteiro a cada edição.

## Decisão

1. **Uma marca na conta, não um terceiro papel.** `users.people_manager_since` diz que a conta de convidado administra
   pessoas. É lida do banco pelo mesmo caminho e com o mesmo cache das permissões, então dar e tirar valem na hora. Ela
   fica fora do catálogo de propósito: nenhum convite a oferece, e a página já publicada, que devolve a lista completa
   de permissões, não consegue dá-la nem tirá-la sem querer. Só o dono a muda, com a passkey.
2. **O alcance.** Quem administra faz com as outras contas de convidado o que o dono faz: convite, permissões, pausa,
   remoção, limites, uso e trilha, e confirma com a própria passkey o que já pedia confirmação. Não alcança o dono, outro
   administrador nem a si mesmo, e só dá permissão que tem. Um convite feito por ele morre se ele perder o poder ou a
   permissão antes do aceite; perder o poder ou a conta também o retira da lista, e a pausa não. O aceite confere quem
   convidou antes de reivindicar o convite: a conta vem sempre antes dos convites dela, na mesma ordem de quem tira o
   poder. As sessões de cada pessoa, os ajustes do sistema e os aparelhos seguem só com o dono.
3. **A trilha dele é a de uma pessoa por vez,** só das que administra, sem o endereço de rede nem o navegador.
4. **Limites por pessoa e por módulo** (TV e PC), por dia da semana: minutos no dia e horários, no fuso da conta. Nenhum
   por padrão. O limite é conferido em `IAccessGrants.HasAsync`, onde toda rota, fluxo aberto e canal direto já pergunta
   pela permissão: nenhum módulo ganha regra. A recusa é um 403 `usage-time`, com o módulo e a hora em que reabre. Quem
   pergunta por conta própria (a chave dos Atalhos) separa os motivos assim: `GetAsync` ainda dá a permissão e `HasAsync` a
   recusa, então foi o tempo. A resposta leva o mesmo tipo, sem a hora, e a trilha guarda `usage_time`.
5. **O fim.** Quando o tempo acaba, `IUserAccessListener` recebe o mesmo aviso de uma permissão de módulo retirada, e o
   que está aberto termina. `GET /me/usage` diz quando fecha e avisa alguns minutos antes. Mais minutos valem só hoje e só
   somam aos minutos: não abrem um horário fechado. Reenviado com a mesma chave de idempotência, o pedido soma uma vez só. Um
   aviso de fim que ainda esperava a vez é descartado se o módulo já reabriu, e quem usava na virada do dia é conferido de novo
   pela regra do dia que começa.
6. **O tempo sai do que o módulo registra,** pela porta `IUsageTimeSource`, nunca da tela aberta. Cada ação vale até 5
   minutos (opção), o que se sobrepõe conta uma vez, e uma soma de canal direto vale no máximo uma janela por ação e
   nunca mais do que o canal durou mais uma janela, porque a última ação também vale os minutos dela: um canal de 1 minuto com
   20 teclas conta 6 minutos, e doze deles, separados, contam 72. Só conta o que chegou à TV.
   O PC mantém um canal de controle por vez, então o fechamento fica com a última abertura antes dele, da mesma TV e do mesmo PC. Só o fechamento de um canal trocado (`replaced`) pode
   chegar logo depois da abertura do seguinte (`DirectOverlapSeconds`), e aí fica com a anterior a ela. Uma abertura mais
   velha que o token de acesso (`IAccessLifetime`) não é usada, porque um canal nunca vive mais que ele.
7. **Falha a favor da pessoa.** Sem conseguir contar, ela entra e o servidor registra. Sem conseguir ler a permissão,
   segue negado, como antes. Uma falha só na leitura dos limites não tira permissão nenhuma.
8. **A pessoa sempre sabe.** `GET /me/usage` mostra o que é medido, os limites, quanto resta e quem administra a conta,
   com os mesmos números que o administrador vê.

### O que a fonte do PC responde

`PcUsageTimeSource`, em Devices, conta para quem usou o PC, nunca para a dona de um PC compartilhado:

- **Pela nuvem:** cada comando que o PC executou, junto dos que vieram perto dele. O que só lê o PC (o estado, o que toca, as pastas) e o
  movimento zero de um botão apertado ficam de fora, porque a tela aberta os repete sozinha. O que rodou sozinho também.
- **Pelo canal direto:** um trecho por canal, da abertura à última vez em que se soube que ele levou algo, também enquanto está aberto. O PC não
  diz à API o que passa por ali: a soma é a dos segundos com tecla ou mouse que o app já mandava a cada minuto, para a paridade.

A trilha não tem linha para o mouse, as teclas e o texto, então o uso tem a tabela dele, `devices.pc_usage`, só com instantes e somas. Ele
fica na memória, onde o limite já o vê, e é gravado de uma vez a cada `PcUsageTime:SaveSeconds` (60) e quando a API para. Sai depois de
`PcUsageTime:RetentionDays` (35).

## Consequências

- O laço que encerra por tempo dorme na memória e só consulta o banco quando alguém com limite está usando o módulo.
- O tempo da TV é o de controlar a TV, não o de assistir. Um canal direto da TV aberto só conta quando fecha. O do PC é o mesmo: ver a tela
  sem mexer nela não conta.
- O limite do PC pode agir até cerca de um minuto depois: é o que o app leva para dizer que o canal começou a ser usado.
- Num canal que leva o PC e a TV, o app soma os dois, e a TV entra também no tempo do PC. O canal leva os dois quando a pessoa passa de uma
  tela para a outra, até ser refeito.
- O que o celular faz sozinho com a TV (ADR 0047) não passa pelo servidor e fica fora da conta e do limite.
- Um canal que não levou nada não avisa que fechou, e o aviso de fechamento não diz quando o canal abriu. A abertura do que
  ficou calado sai quando um canal seguinte fecha, então não muda o tempo dos outros. Se um canal fecha por outro motivo e
  o aviso só chega depois de o seguinte abrir, os dois contam a menos, a favor da pessoa. O canal substituído só é pareado com
  a abertura anterior à última quando o computador não abriu outro depois dela, em nenhuma TV ou conta, até a sobreposição
  depois do fechamento.
- Um desligamento agendado confere a permissão na hora de enviar: fora do tempo da pessoa que o pediu, ele é cancelado.
- Outra instância percebe uma mudança em até 30 segundos, como nas permissões.
- O fuso padrão tem uma diferença fixa de reserva, para um servidor sem a base de fusos.

## Alternativas consideradas

- **Papel novo:** o token, o banco e as políticas de todos os módulos só conhecem dois papéis, e a versão no ar recusaria
  o terceiro.
- **Permissão nova no catálogo:** o banco, o convite e a edição usam a mesma lista. Exigiria refazer as restrições e
  exceções nos três, e uma página antiga a apagaria ao salvar.
- **Regra em cada módulo:** repetiria a conta e deixaria um caminho novo sem limite.
- **Contar pela tela aberta:** mede o app esquecido aberto, não o uso.
