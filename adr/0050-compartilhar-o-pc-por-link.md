# 0050. Compartilhar o PC por link

- **Status:** Proposto
- **Data:** 25/12/2026

## Contexto

Cada conta pareia e controla os próprios PCs, e nenhuma alcança o de outra. O [ADR 0021](0021-controle-e-tela-do-pc-em-devices.md)
pôs o controle em `Devices` com essa regra, e `PcAgentResolver` a escrevia assim: "nunca há reserva no PC de outra pessoa".
Quem quer deixar outra pessoa usar um computador só tem hoje como entregar a própria conta, com arquivos, desbloqueio e tudo mais.

A TV já se compartilha por um link de uso único ([ADR 0043](0043-de-quem-e-a-tv.md), etapa e). O PC pede mais cuidado: quem o controla
age na sessão aberta de outra pessoa, e parte do que ele faz passa por um canal direto que a API não vê.

## Decisão

1. **A regra muda.** "Nunca o PC de outra pessoa" passa a ser: **só o PC que a conta pareou ou que a conta que o pareou compartilhou com
   ela, e neste só o que foi compartilhado.** O papel de administrador continua sem dar nada sobre o PC de outra conta.
2. **Compartilhar é como na TV.** A dona do PC (`Agent.PairedBy`) cria um link de uso único; a outra pessoa o abre com a própria conta e
   aceita. O segredo (256 bits) só aparece na resposta da criação, e o banco guarda o SHA-256. Nenhum dos lados vê uma lista de contas. O
   link que não pode ser aceito (desconhecido, usado, vencido, cancelado, da própria conta, de um PC removido, mais antigo que a retirada
   da pessoa) tem uma resposta só, 410. É a mesma quando a conta que criou o link foi revogada ou deixou de usar o módulo, conferido na hora
   de aceitar, no PC e na TV; a conta só pausada segue valendo, porque volta com o que tinha.
3. **Escopos.** `control` (mouse, teclado e mídia; sempre presente), `screen` (ver a tela) e `power` (a rota de energia). Aceitar não dá
   permissão nenhuma à conta: ela precisa de `module:pc` para aceitar e usar, e de `pc:screen` para a tela, como no próprio PC.
4. **Nunca se compartilha:** arquivos, desbloqueio da sessão, pareamento, nome, remoção e cuidado do agente. Também ficam com a dona a
   leitura da área de transferência (pode ter uma senha que quem não vê a tela não veria) e a escolha da tampa (um ajuste que continua
   valendo depois).
   - **A TV do PC também não se compartilha com ele.** Quem recebeu o PC com `control` pode conectar uma TV nova por ele só enquanto
     ele não controla nenhuma, e a TV fica da dona do PC ([ADR 0043](0043-de-quem-e-a-tv.md), ponto 5 e etapa a). Num PC em uso, a TV
     nunca é trocada, e dela só se diz que existe. O PC precisa ser nomeado no pedido (item 6), e o fim do acesso (item 7) fecha isto
     também; a TV já conectada continua com a pessoa até a dona a retirar dela.
5. **Recusar é o padrão.** Cada rota do PC declara o que pede de quem recebeu o PC (`ForMembersWith`, `OnlyForTheOwner`). A rota que não
   declara nada é recusada, e um teste percorre todas as rotas mapeadas. A conferência fica no filtro que escolhe o PC e em
   `PcAgentResolver`, então quem esquece uma ainda encontra a outra. No canal direto, a oferta, a extensão, a reconciliação e a conferência
   depois do aceite usam a mesma regra, `PcRtcRights`.
6. **Sem o pedido nomear um PC, o próprio sempre vence,** mesmo fora do ar ou com o controle desligado: um comando pensado para o próprio
   PC nunca cai no de outra pessoa. O compartilhado precisa ser nomeado (`pcId`), a não ser para quem não tem nenhum próprio.
7. **O acesso acaba na hora.** Retirar, sair, diminuir os escopos, pausar a conta e remover o PC fecham o canal direto daquela pessoa,
   soltam as teclas e os botões que ela segurava, cancelam o desligamento que ela deixou agendado e esquecem a lista de PCs dela. Perder
   `module:pc` faz o mesmo, também quando são os limites de uso ([ADR 0051](0051-administracao-de-pessoas-e-tempo-de-uso.md)) que fecham
   o PC para ela por agora. Diminuir os escopos fecha com `rescoped`, e o app abre outro canal com o que sobrou; o desligamento só é
   cancelado se `power` saiu. A tecla que estava a caminho é solta de novo no fim do pedido que a apertou, também quando o app o larga.
8. **No canal direto quem manda é a dona do PC,** qualquer que seja o papel: ela toma o canal de quem o estiver usando. Quem recebeu o PC,
   mesmo o administrador, nunca o toma de ninguém, nem com uma oferta só da TV daquele PC. Num PC que não foi compartilhado com ele, o
   administrador continua podendo tomar o canal com a oferta da TV.
9. **Confirmação.** Criar um link e aumentar os escopos de alguém pedem a confirmação de parear um PC: a passkey para o administrador, a
   senha para as outras contas. Diminuir, retirar, cancelar e sair não pedem nada, porque só tiram acesso.
10. **A dona vê o que foi feito.** A trilha guarda quem compartilhou, aceitou, mudou, saiu e retirou, com a conta atingida na coluna nova
    `subject_user_id`, e cada comando auditado leva a conta que o mandou. `GET /pcs/{id}/history` mostra isso à dona do PC. Movimento,
    teclas e texto continuam fora da trilha de todos.

Os números são opções em `Modules:Devices:PcSharing`: `LinkHours` (48), `MaxLinksPerPc` (5), `RetentionDays` (30, nunca menor que a vida de
um link), `UseMinutes` (10, o intervalo entre duas gravações do último uso) e `HistoryItems` (100).

## Consequências

- **`control` alcança muito.** Quem tem mouse e teclado pode abrir o menu do Windows e desligar o PC, ou abrir um arquivo na tela dele. Os
  escopos limitam o que o app oferece e o que a API manda, não o que uma pessoa faz com um teclado. A dona compartilha com quem confia.
- **Conta da dona pausada.** Como na TV, quem recebeu continua usando, e ninguém administra o compartilhamento até a conta voltar. O mesmo
  vale para a dona fora do tempo de uso dela.
- **Reinstalar o agente** cria um PC novo ([ADR 0030](0030-reinstalacao-do-agente-no-mesmo-pc.md)): as TVs passam para ele, os
  compartilhamentos não. A dona compartilha de novo.
- **Desligamento agendado.** O PC guarda a contagem (até um dia) e só aceita o cancelamento do aparelho que a pediu. Por isso ela é gravada
  com a filiação antes de o comando sair. Se o PC estava sem conexão, ou não respondeu, quando o acesso acabou, o cancelamento vai quando ele
  voltar e disser que ainda espera; até lá a dona vê o desligamento no estado do PC e pode cancelá-lo. Um PC que não volta a
  falar com a API antes da hora desliga, e um que foi removido sem conexão não recebe mais nada.
- **Outra instância da API** só descobre a mudança pelo banco: a lista em memória dela vale até 5 segundos, e um canal aberto por ela, até a
  vida máxima do canal. É o limite que já valia para a perda de permissão.
- **O contrato HTTP publicado ainda não tem as rotas de compartilhamento.** O app confere, ao compilar, que toda rota publicada do PC tem
  quem a chame; elas entram no contrato junto com a tela que as usa.
- **Desfazer:** voltar a versão. As tabelas `devices.pc_share_links` e `devices.pc_members` e a coluna nova ficam sem uso.

## Alternativas consideradas

- **Dar `module:pc` ao convidado e deixá-lo alcançar o PC do administrador:** a permissão não diz qual PC nem de quem, e só o
  administrador poderia compartilhar.
- **Pôr os escopos na conta, e não no compartilhamento:** a mesma pessoa pode ter a tela de um PC e só o controle de outro.
- **Apagar a linha ao retirar a pessoa:** um link mais antigo a traria de volta. A linha fica, marcada, pelo prazo de retenção.
- **Avisar o fim do acesso pela outbox, como faz o módulo da TV:** o canal e a lista de PCs estão no mesmo módulo, então o fechamento é
  direto e não espera a entrega.
