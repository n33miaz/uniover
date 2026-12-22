# 0043. De quem é a TV

- **Status:** Proposto
- **Data:** 22/12/2026

## Contexto

A base do produto é cada conta conectar os próprios PCs e TVs, ter os próprios dados e não depender de ninguém.
Compartilhar é um extra, nunca uma condição. A TV ainda não segue essa regra. Na `develop` de hoje (caminhos a partir de
`apps/api/src/Modules/`; `Tv/` é `Tv/UniOver.Modules.Tv/` e `Devices/` é `Devices/UniOver.Modules.Devices/`):

- `ConfiguredTv` não tem dono. `UpdatedBy` é quem salvou por último (`Tv/Domain/ConfiguredTv.cs`).
- O administrador vê todas as TVs (`Tv/Features/Selection/TvSelection.cs`, `Tv/Features/Tvs/ManageTvs.cs`).
- Uma conta sem filiação, sem a marca de retirada e com o módulo da TV (ou anterior aos convites) segue a TV padrão do
  administrador (`TvSelectionService.Decide`).
- Adicionar, renomear, ajustar, mover, excluir e compartilhar uma TV são rotas com a confirmação `tv.bind-agent`, só do
  administrador (`ManageTvs.cs`, `Tv/Features/Config/BindAgent.cs`). Ele também pode mover a TV de outra conta para um
  PC dele.
- Procurar e escolher a TV na rede já é limitado, para quem não é administrador, aos PCs que a conta pareou. Para o
  administrador, e para a lista de escolha da configuração, contam também os PCs das TVs de que a conta é membro
  (`Tv/Features/Config/TvLinkedAgents.cs`).
- O administrador pede o pareamento de qualquer TV; as outras contas, só das TVs de PCs que parearam
  (`Tv/Features/Pair/Pair.cs`).
- A TV padrão é uma só na instalação (índice único parcial em `Tv/Persistence/TvDbContext.cs`).

## Decisão

1. **A TV é da conta que pareou o PC que a controla.** O dono é lido do PC (`Agent.PairedBy`, em
   `Devices/Domain/Agent.cs`) por uma porta de contrato do Devices, sem coluna nova: um PC controla uma TV só (índice
   único `ix_tvs_agent_slug`) e uma TV só passa entre PCs da mesma conta. `ConfiguredTv.UpdatedBy` é o último editor e
   nunca prova posse.
   - **PC removido.** A remoção marca `RevokedAt` e a linha continua, com `PairedBy`. A porta precisa responder também
     por um PC removido, para a conta mover a TV para um PC novo ou excluí-la.
2. **O dono da TV, qualquer que seja o papel,** renomeia, exclui, move entre os próprios PCs, escolhe a TV na rede,
   pareia, ajusta as opções e compartilha. Quem recebeu o compartilhamento só usa, dentro das próprias permissões. O
   papel de administrador, sozinho, não dá nada sobre a TV de outra conta.
3. **Compartilhar é sempre uma filiação explícita.** A regra de seguir a TV padrão acaba. O convite feito pelo
   administrador oferece "compartilhar a minha TV", com as TVs dele para escolher. A escolha pronta "só controlar a TV"
   cria esse compartilhamento; sem ele, não daria acesso a nada.
4. **Cada conta tem a sua TV padrão,** no lugar de uma para a instalação inteira.
5. **Procurar, escolher e mover usam só os PCs que a conta pareou.** `TvLinkedAgents` perde a parte compartilhada.
6. **Confirmação recente.** O ADR 0042 mantém `tv.bind-agent` fechada ao convidado, e ela continua fechada. A lista
   muda assim: para mover ou excluir a **própria** TV, a conta usa a mesma confirmação com que já pareia o próprio PC. O
   administrador confirma com a passkey (`tv.bind-agent`, a de `/pairing/approve`); o convidado, com a senha, como em
   `devices.pair-self` (`/pairing/approve-own`). A rota confere que a TV é da conta antes de aceitar.

## Transição

Nesta ordem. Cada etapa sobe sozinha e ninguém perde uma TV que usa hoje. `GET /api/v1/tv/tvs/access`
(`Tv/Features/Access/TvAccess.cs`) já devolve as TVs de cada conta pedida e serve de comparação: guardar a resposta de
todas as contas antes de cada etapa.

**a. Só os próprios PCs (ponto 5).** Vem primeiro porque, sem isso, cada filiação criada na etapa b deixaria a conta
procurar TVs no PC de outra pessoa e movê-las. Junto entra a parte do ponto 1 sobre mover: o PC novo tem de ser da mesma
conta que o PC atual da TV.

- Conferir: a conta não lista, não procura e não escolhe PC que não pareou; o administrador não move a TV de outra conta
  para um PC dele (`PATCH /tvs/{id}` e `PUT /config/agent`); a resposta de acesso não muda.
- Desfazer: voltar a versão. Não há dado novo.

**b. Transformar o acesso implícito em filiação, uma vez e sem repetir efeito.** As contas que seguem a TV padrão viram
membros dela. O administrador vira membro das TVs de outras contas, que hoje ele vê pelo papel. A permissão mora no
Identity e quem pareou mora no Devices, então a conversão roda na aplicação, pelas portas de contrato, e não numa
migração SQL do módulo da TV que lesse outros schemas. Ela registra as filiações que criou.

- Conferir: a resposta de acesso de cada conta é igual à de antes; o administrador é membro de toda TV que não é dele;
  rodar de novo não cria nada.
- Desfazer: apagar só as filiações registradas, direto, sem criar a marca de retirada (`TvMemberOptOut`). A retirada
  normal de membros criaria a marca e a conta deixaria de seguir a TV padrão.
  Antes, `Modules__Tv__ConvertImplicitAccess=false` (ou a versão anterior), senão a próxima partida converte de novo:
  `WITH c AS (DELETE FROM tv.tv_member_conversions RETURNING *) DELETE FROM tv.tv_members m USING c
  WHERE (m.tv_id, m.user_id, m.added_at) = (c.tv_id, c.user_id, c.created_at);`

**c. O convite cria o compartilhamento explícito (ponto 3).** O Identity guarda no convite as TVs escolhidas e, no
aceite, o módulo da TV cria a filiação por uma porta de contrato, conferindo de novo que as TVs são de quem convidou.

- Conferir: a conta nova vê exatamente as TVs escolhidas; TV de outra conta no convite é recusada.
- Desfazer: voltar a versão. As filiações já criadas continuam válidas.

**d. As duas regras implícitas saem do código:** seguir a TV padrão e o administrador ver tudo. A conta vê as TVs que
são dela (pela porta) e as TVs de que é membro. A posse precisa contar na visibilidade: o pareamento feito pelo
administrador pode não criar filiação nenhuma para ele.

- Conferir: a resposta de acesso de quem já existia não muda; uma conta nova com o módulo e sem convite não vê TV
  nenhuma; o administrador retirado de uma TV de outra conta recebe 404.
- Desfazer: voltar a versão. As filiações não atrapalham as regras antigas.

**e. Rotas de dono abertas a toda conta, para as próprias TVs** (pontos 2 e 6). Cada rota confere a posse no servidor;
TV que não é da conta responde como hoje responde a TV que a conta não vê.

- Conferir, com um convidado e um administrador: cada um faz tudo na própria TV; nenhum renomeia, move, exclui, pareia,
  ajusta ou compartilha a TV do outro; o membro usa e não administra.
- Desfazer: voltar a versão. As rotas voltam a ser só do administrador e as TVs continuam como estão.

**f. TV padrão por conta (ponto 4).** A escolha passa a ser guardada por conta, começando pela padrão global para quem a
vê. A coluna `is_default` fica até a etapa ser confirmada. A recusa de excluir a TV padrão (`ManageTvs.cs`) passa a
permitir que o dono exclua a própria TV, mesmo sendo a única.

- Conferir: cada conta abre na TV que abria antes; mudar a padrão de uma conta não muda a das outras; uma conta com uma
  TV só consegue excluí-la.
- Desfazer: voltar a versão, que volta a ler `is_default`. As escolhas por conta se perdem.

## Consequências

- **Janela entre as etapas b e d (encontrada no código).** Entre rodar a etapa b e subir a d, a regra implícita continua
  ligada. Quem aceitar um convite ou ganhar o módulo da TV antes da etapa c, ou ganhar o módulo por
  `SetGuestPermissions` depois dela, passa a usar a TV padrão sem filiação e a perderia na etapa d. Para cumprir "ninguém
  perde", a conversão da etapa b, que não repete efeito, precisa rodar de novo imediatamente antes de a etapa d valer.
  Depois da d, quem ganha o módulo fora do convite só vê uma TV quando alguém a compartilha.
- **Mudanças nas portas.** `IAgentDirectory` hoje não diz quem pareou. A porta nova responde apenas se uma conta pareou
  um PC, inclusive removido, sem expor de quem é o PC alheio. A etapa b também precisa listar no Identity as contas que
  seguem a TV padrão; `IAccountRoleDirectory` só responde conta a conta.
- **Rotas que hoje confiam no papel.** Além das citadas, membros, relatórios de limpeza, apps, catálogo do Modo Foco
  (`ManageTvs.cs`) e `POST /pair` precisam conferir a posse nas etapas d e e.
- **Ainda não decidido: com quem compartilhar.** Só o administrador lista contas (`GET /guests`). O dono que não é
  administrador pode compartilhar pela decisão, mas não tem como escolher a pessoa. A etapa e precisa definir isso sem
  expor a lista de contas.
- **Ainda não decidido: confirmação do convidado fora de mover e excluir.** Hoje renomear, ajustar opções, adicionar e
  mudar membros pedem `tv.bind-agent`, fechada ao convidado. O ponto 6 só trata de mover e excluir. A etapa e precisa
  dizer o que cada uma das outras pede; compartilhar dá acesso a outra pessoa e não deve ficar sem resposta.
- **TV de conta desativada.** Se o dono é retirado, o administrador não herda a TV: os membros continuam usando e
  ninguém a renomeia, move ou exclui. Um PC novo pareado por outra conta não recebe essa TV.
- **Remover o PC de outra conta continua possível.** `/devices/agents/{id}/revoke` é do administrador
  (`Devices/Features/RevokeAgent/RevokeAgent.cs`). A TV para de responder até o dono parear um PC novo e movê-la. Este
  ADR não muda essa rota.
- **Tela "TVs por pessoa".** Ela tira o nome do computador da lista de PCs do administrador
  (`apps/web/src/app/modules/settings/tv-people.page.ts`). Depois da etapa a, TVs em PCs de outras contas aparecem como
  "Sem computador"; a tela precisa de outro texto.
- **Avisos de permissão.** Depois da etapa b o administrador é membro das TVs de outras contas e passa a receber o aviso
  de permissão pendente delas (`Tv/Features/Permission/Permission.cs`) até ser retirado.

## Alternativas rejeitadas

- **Coluna de dono na tabela de TVs:** repete o que o PC já diz e pode discordar dele a cada troca de PC ou
  reinstalação. `UpdatedBy` não serve para preenchê-la.
- **Manter o administrador acima de tudo:** a conta dependeria de outra pessoa e a TV dela não seria dela.
- **Manter a TV padrão como compartilhamento implícito:** o dono não escolhe nem vê quem recebe, e toda conta nova com o
  módulo entraria numa TV alheia.

## Fora do escopo

Enquanto não houver decisão própria, vale:

- **Chaves da Siri:** criar e revogar continuam só do administrador, e só para TVs que ele vê pela regra nova (própria
  ou compartilhada com ele). A chave só funciona enquanto a conta que a criou vê a TV; hoje a execução supõe o papel de
  administrador (`Tv/Features/Siri/SiriCommand.cs`) e a etapa d precisa trocar essa suposição.
- **Presença do PC:** o serviço de presença e o que ele permite (ADR 0025) não mudam.
- **Cômodos (layout):** ler segue a visibilidade da TV. Gravar continua só do administrador
  (`Tv/Features/Layout/TvLayoutEndpoint.cs`), e a partir da etapa d só na TV que é dele. O layout da TV de outra conta
  fica sem edição até a decisão.
