# 0058. Família e convidados

- **Status:** Aceito
- **Data:** 27/12/2026

## Contexto

Quem conecta uma TV, um PC, um ar-condicionado ou uma lista de compras quer dar isso à família de uma vez, e a um convidado por
um tempo. Hoje cada módulo tem o próprio link, a própria lista de pessoas e as próprias palavras
([0043](0043-de-quem-e-a-tv.md), [0050](0050-compartilhar-o-pc-por-link.md), [0024](0024-modulo-shopping.md)), a permissão do módulo é
dada em outro lugar, e nenhum acesso tem fim. O ar-condicionado seria a quarta cópia.

O Identity já tem um grupo de contas que se aceitaram (`Household`), com rotas e trilha, que não dá acesso a nada e que nenhuma tela
nem módulo usa. O levantamento, as telas e os pedidos estão em [`docs/plans/family.md`](../docs/plans/family.md).

## Decisão

1. **Uma filiação só, no Identity, com fim.** O grupo que já existe passa a ser a família: `until` na filiação e a tabela
   `identity.household_shares` com o que é compartilhado (um módulo inteiro ou uma coisa, para a família ou para uma pessoa). Nada é
   copiado para os módulos.
2. **O módulo pergunta na conferência.** `IFamilyAccess` responde o que a conta recebeu e até quando, com a mesma leitura e o mesmo
   cache das permissões. O módulo confere, nas tabelas dele, que a coisa ainda é de quem compartilhou.
3. **O fim é exato e não precisa de limpeza.** A hora do servidor é comparada a cada conferência, também com a resposta já em
   memória. O canal direto é oferecido só pelo tempo que resta. O cliente manda uma escolha ("um dia", "fim de semana"), nunca o
   instante do fim.
4. **O que é recebido traz a permissão, e só para aquilo.** Para qualquer outra coisa vale a permissão gravada na conta, e usar ou
   compartilhar algo próprio também depende dela. Nada recebido é dado adiante.
5. **Cada conta tem uma família própria e pode estar em outras.** Quem compartilha dá só o que é seu. Transferir uma família deixa de
   existir. Pausar a conta de quem compartilha não tira nada de ninguém; remover a conta encerra a família.
6. **Família e convidado.** A família recebe o que é da família, também o que for conectado depois. O convidado recebe só o que foi
   escolhido para ele, e não convida nem vê as outras pessoas. Os dois podem ter fim, ser pausados, removidos, e sair.
7. **Um link, uma página para aceitar.** Uso único, 48 horas, segredo só na resposta da criação. Serve a quem tem conta e a quem não
   tem. A conta nova nasce com a permissão de usar um PC e uma TV que ela mesma conectar (o PC com a tela; a TV com controle, energia e
   abrir apps), porque toda conta ativa pode conectar o próprio computador. Isso não abre nada de outra pessoa; arquivos, vídeos e os
   outros módulos ficam de fora, e uma opção troca a lista ou a esvazia. A permissão é dada só na criação da conta: dada ao conectar o
   computador, devolveria o que o administrador tirou. A conta aparece em Pessoas; quem não é o dono nem administra pessoas cria no
   máximo 5, e uma opção desliga isso.
8. **Aumentar pede confirmação; diminuir, não.** A exceção é repetir o mesmo prazo de quem ainda está dentro, num toque, até dois
   prazos a partir de agora.
9. **O [ADR 0051](0051-administracao-de-pessoas-e-tempo-de-uso.md) continua valendo.** Os limites de uso fecham também o que veio pela
   família, e quem administra pessoas pausa, limita e remove qualquer conta de convidado, venha de onde vier.

O que muda nos anteriores: no 0043, o compartilhamento explícito pode ser "todas as TVs", e a remoção da conta do dono encerra o que veio
pela família; no 0050, os itens 2 e 9 passam a valer pela família, e os escopos continuam; no 0024, a pessoa mantém a própria lista
enquanto usa a da família.

## Consequências

- Saem cerca de 7.100 linhas e entram cerca de 3.000, por estimativa. Três telas ficam no lugar de dez.
- Uma tecla da TV continua com duas consultas ao banco. A leitura das permissões, uma a cada 30 segundos por conta, passa a ler duas
  tabelas a mais.
- Todo acesso compartilhado passa a depender do Identity. Já dependia para a permissão, e uma falha de leitura nega, como hoje.
- Uma mudança feita em outra instância vale em até 30 segundos, como nas permissões. O fim por tempo não tem essa espera.
- O fluxo aberto da TV termina em até 15 segundos depois do fim. Faltando menos de 30 segundos, o canal direto não é oferecido e os
  comandos vão pela nuvem.
- O fim por tempo não deixa linha própria na trilha: a última linha da pessoa diz até quando ia.
- Não há notificação fora do app. O aviso antes do fim aparece só nele.
- **Transição.** As filiações de hoje valem ao lado da família até a conversão, que cria para cada pessoa um convidado sem fim com
  exatamente o que ela já usa. As rotas antigas ficam até 30 dias sem nenhum link novo criado por elas.
- **Desfazer.** Antes da conversão, uma opção por módulo desliga a pergunta à família. Depois dela, a versão anterior lê as linhas
  antigas, que ficam marcadas; a de quem foi removido é apagada na remoção e não volta.

## Alternativas consideradas

- **Copiar a filiação para cada módulo por evento,** como o convite faz hoje com as TVs: grava uma linha por pessoa e por coisa, precisa
  de outro evento a cada coisa nova e de um serviço que apague no fim. Até ele rodar, o acesso continua.
- **Juntar só o segredo e o aceite num código comum:** tira a repetição menor e deixa quatro listas de pessoas e quatro telas.
- **Papel novo no token:** toda política conhece dois papéis, e o token duraria mais que o fim do acesso.
- **A família como dona das coisas:** sair exigiria dividir, e quem conectou perderia o que é seu.
- **Uma família com vários donos:** cada um dá o que é seu. Dois adultos que conectam coisas têm duas famílias, uma dentro da outra.
- **Escolher numa lista de contas:** ninguém vê quais contas existem (0043). O link serve a quem tem conta e a quem não tem.
- **Juntar a lista de compras da pessoa com a da família:** ao sair, não haveria como separar.
