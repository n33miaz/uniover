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
   - **Exceção: conectar uma TV nova por um PC compartilhado e livre.** Quem recebeu um PC com `control`
     ([ADR 0050](0050-compartilhar-o-pc-por-link.md)) o vê na lista e, se ele não controla TV nenhuma, procura, escolhe,
     cria e pareia por ele. Trocar a TV de um PC a tira de todos que a usam, então o PC em uso é recusado no servidor (409),
     sem nada chegar ao agente. Mover, trocar o PC da TV padrão e a escolha automática do PC continuam só nos próprios.
   - A TV criada assim é da conta que pareou o PC (ponto 1). Quem a conectou vira membro dela na mesma transação e só a usa.
6. **Confirmação recente.** O ADR 0042 mantém `tv.bind-agent` fechada ao convidado, e ela continua fechada. A lista
   muda assim: para mover ou excluir a **própria** TV, a conta usa a mesma confirmação com que já pareia o próprio PC. O
   administrador confirma com a passkey (`tv.bind-agent`, a de `/pairing/approve`); o convidado, com a senha, como em
   `devices.pair-self` (`/pairing/approve-own`). A rota confere que a TV é da conta antes de aceitar.

## Transição

Nesta ordem. Cada etapa sobe sozinha e ninguém perde uma TV que usa hoje. `GET /api/v1/tv/tvs/access`
(`Tv/Features/Access/TvAccess.cs`) já devolve as TVs de cada conta pedida e serve de comparação: guardar a resposta de
todas as contas antes de cada etapa.

As etapas a, b, c e d, as partes 1 e 2 da etapa e e a parte 1 da etapa f estão no código. O texto do contexto acima descreve a `develop` de antes delas.

**a. Só os próprios PCs (ponto 5).** Vem primeiro porque, sem isso, cada filiação criada na etapa b deixaria a conta
procurar TVs no PC de outra pessoa e movê-las. Junto entra a parte do ponto 1 sobre mover: o PC novo tem de ser da mesma
conta que o PC atual da TV.

- Conferir: a conta não lista, não procura e não escolhe PC que não pareou; o administrador não move a TV de outra conta
  para um PC dele (`PATCH /tvs/{id}` e `PUT /config/agent`); a resposta de acesso não muda.
- Desfazer: voltar a versão. Não há dado novo.
- **PC compartilhado e livre: feito na API** (`Tv/Features/Config/TvSharedPcs.cs`). A conferência é separada de `TvLinkedAgents`,
  que também decide mover, trocar e a escolha automática. O compartilhamento é lido a cada pedido.
  - `GET /config/agent` traz também os PCs compartilhados, com `shared` e `inUse`. `tvId` só vem para uma TV que a conta vê; para
    outra, `inUse` é verdadeiro, `tvId` é nulo e nada mais sobre ela sai. A lista de `GET /config` continua só com os PCs que a
    conta pareou, os únicos que a troca do PC da TV aceita.
  - **Em uso** é o PC com uma TV salva, o que o conector diz controlar (`tv.kind.*`, a TV do `hello` ou `controlled` na procura) e
    o que não tem como dizer (fora do ar, ou ainda sem `hello`). `GET /tvs/nearby` com o PC no pedido, `POST /tvs/nearby/select`,
    `POST /tvs` e `POST /pair` respondem 409. A escolha confere de novo logo antes de o comando sair.
  - **Uma pessoa por vez.** Quem escolhe a TV segura o PC por até 15 minutos, em memória, e só ela o encontra livre depois de o
    conector reiniciar já com a TV. Se a API reiniciar nesse meio tempo, o PC fica em uso até o dono dele conectar a TV.
  - **O conector de hoje só procura TVs depois de ter uma configurada,** e então declara `tv.kind.*`. Um PC sem TV salva aparece em uso
    quando ainda aponta para uma, e a procura responde `unsupported` quando não aponta para nenhuma. A procura num PC livre depende
    de o conector declarar `tv.discovery.v1` e `tv.select.v1` também sem TV.
  - `POST /pair` vale para quem recebeu o PC só na TV que conectou por ele (`tv.tv_members.connected_on`), enquanto ainda a vê e o
    PC ainda a controla.
  - PC sem compartilhamento, com o compartilhamento encerrado ou desconhecido: a mesma resposta de antes.
  - Conferir: um PC em uso recusa as quatro rotas e o agente não recebe nada; dois membros ao mesmo tempo terminam com uma TV só;
    quem conectou a TV recebe 404 nas rotas de dono dela.
  - Desfazer: `Modules__Tv__OfferSharedPcs=false` devolve as respostas de antes. As TVs já conectadas e as filiações ficam.

**b. Transformar o acesso implícito em filiação, uma vez e sem repetir efeito.** As contas que seguem a TV padrão viram
membros dela. O administrador vira membro das TVs de outras contas, que hoje ele vê pelo papel. A permissão mora no
Identity e quem pareou mora no Devices, então a conversão roda na aplicação, pelas portas de contrato, e não numa
migração SQL do módulo da TV que lesse outros schemas. Ela registra as filiações que criou.

- Conferir: a resposta de acesso de cada conta é igual à de antes; o administrador é membro de toda TV que não é dele;
  rodar de novo não cria nada.
- Desfazer, só enquanto a etapa d não subiu (depois dela, apagar uma filiação tira a TV da conta, e nenhuma partida
  converte de novo): apagar só as filiações registradas, direto, sem criar a marca de retirada (`TvMemberOptOut`). A retirada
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
- **Última conversão.** A conversão da etapa b roda uma última vez na partida, antes de a API atender. Na mesma
  transação ela grava a linha única de `tv.tv_implicit_access_end`; com a linha gravada, nenhuma partida converte de novo.
  Duas instâncias disputam a mesma trava de filiações, e a segunda encontra a linha pronta.
  - Linha ausente e conversão com erro, ou leitura recusada pelo próprio banco (sem permissão): três tentativas e a
    partida falha; a versão que está no ar continua atendendo.
  - Tabela da linha ou esquema `tv` ausente (a parte da TV não está instalada nesse banco): a API sobe na hora, sem
    esperar, as rotas da TV e a Siri respondem 503, e a leitura é tentada de novo até a linha aparecer.
  - Linha ausente e `Modules__Tv__ConvertImplicitAccess=false`: a partida falha com a explicação. Com a linha gravada, a
    opção não tem efeito.
  - Linha ilegível (banco fora) também depois das três tentativas: a API sobe, as rotas da TV e a Siri respondem 503, o
    desligamento agendado espera, e a leitura é tentada de novo até dar certo. Ninguém recebe "você não tem TV" por engano.
- **Convite com lista de TVs.** A conversão nunca dá a TV padrão à conta que nasceu de um convite com lista: o Identity
  guarda a lista e quem aceitou na mesma transação da conta, então a resposta não depende de a entrega já ter chegado, de
  qual versão entrega, nem de as TVs ainda serem de quem convidou. O convite sem lista, aceito depois da última conversão,
  não compartilha nada. Num banco já convertido sem essa regra, a entrega feita pela versão nova ainda desfaz a filiação
  que a conversão criou fora da lista.
- **Troca de versão.** Enquanto a versão antiga ainda atende depois da conversão, o convite com lista que ela entrega
  compartilha só as TVs da lista. A conta que ela cria sem lista, ou à qual ela dá o módulo da TV, não vê TV nenhuma na
  versão nova até alguém compartilhar uma; antes da conversão, o módulo dado vira filiação na TV padrão. A versão antiga
  não pode ganhar instância nova depois da conversão sem `Modules__Tv__ConvertImplicitAccess=false`, porque a partida dela
  converte de novo; por isso a publicação continua num horário de pouco uso.
- Desfazer: voltar a versão, com `Modules__Tv__ConvertImplicitAccess=false` nela. Sem isso, a versão anterior converte a
  cada partida: o administrador vira membro das TVs novas de outras contas, as contas novas viram membros da TV padrão, e
  essas filiações continuam valendo quando a versão nova voltar. A linha gravada fica; na volta, a versão nova não
  converte outra vez, e quem só usou a TV padrão pela regra antiga nesse intervalo precisa de um compartilhamento.

**e. Rotas de dono abertas a toda conta, para as próprias TVs** (pontos 2 e 6). Cada rota confere a posse no servidor;
TV que não é da conta responde como hoje responde a TV que a conta não vê.

- Conferir, com um convidado e um administrador: cada um faz tudo na própria TV; nenhum renomeia, move, exclui, pareia,
  ajusta ou compartilha a TV do outro; o membro usa e não administra.
- Desfazer: voltar a versão. As rotas voltam a ser só do administrador e as TVs continuam como estão.
- **Parte 1, a API: feita.** Uma conferência só (`Tv/Features/Selection/TvOwnerAccess.cs`), sobre a mesma pergunta de posse
  da etapa d, vale para toda rota que cuida de uma TV. O papel só escolhe a confirmação: passkey (`tv.bind-agent`) para o
  administrador, senha (`devices.pair-self`) para as outras contas.
- **Parte 2, compartilhar por link: feita na API** (`Tv/Features/Sharing/TvShareLinks.cs`). Falta a tela (parte 3).
  - O dono cria o link com a mesma confirmação de mudar membros. O segredo (256 bits) aparece só na resposta da criação; o
    banco guarda o SHA-256. O link vale uma vez, por 48 h, e cada TV tem no máximo 5 esperando
    (`Modules__Tv__ShareLinkHours`, `Modules__Tv__MaxShareLinksPerTv`). Links encerrados somem 30 dias depois
    (`Modules__Tv__ShareLinkRetentionDays`).
  - Quem abre o link entra com a própria conta, precisa do módulo da TV e aceita. O servidor confere de novo que quem criou
    ainda é dono da TV, gasta o link e cria a filiação na mesma transação. A marca de retirada da conta é apagada.
  - Link desconhecido, usado, vencido, cancelado, de quem não é mais dono ou aceito por quem o criou: a mesma resposta (410).
    Quem já é membro recebe sucesso, e o link é gasto.
  - `GET /tvs/{id}/members` devolve ao dono o nome dos membros daquela TV, e de mais ninguém.
  - Desfazer: voltar a versão. As filiações aceitas continuam; a tabela `tv.tv_share_links` fica sem uso.
- O administrador continua confirmando com a passkey toda mudança que já a pedia, inclusive renomear e ajustar a própria TV.
  A posse é conferida antes da confirmação.
- Em `PUT /tvs/{id}/members`, o dono que não é administrador só retira pessoas da própria TV; para acrescentar, usa o link. Um id que ainda não
  é membro recusa o pedido inteiro (400), nada é gravado, e a resposta é a mesma para uma conta que existe e para um id que
  não existe.
- A TV que não é da conta, compartilhada ou não, responde nas rotas de dono o mesmo 404 de um id que não existe. As duas
  rotas `/config` tratam da TV padrão da instalação e ficam para a etapa f.

| Rotas em `/api/v1/tv` | Antes | Agora |
| --- | --- | --- |
| `PATCH /tvs/{id}` sem trocar o PC (nome e ajustes) | administrador que vê a TV, passkey | conta dona; passkey para o administrador, sem confirmação para as outras contas |
| `PATCH /tvs/{id}` trocando o PC | administrador que vê a TV, passkey | conta dona, com confirmação |
| `POST /tvs` | administrador, em PC próprio, passkey | conta com o módulo, em PC próprio ou compartilhado e livre, com confirmação |
| `DELETE /tvs/{id}` | administrador que vê a TV, passkey | conta dona, com confirmação |
| `PUT /tvs/{id}/members` | administrador que vê a TV, passkey | conta dona, com confirmação; só o administrador acrescenta pessoas, as outras contas só retiram |
| `GET /tvs/{id}/members`, `cleanup-reports`, `apps`, `focus-catalog` | administrador que vê a TV | conta dona |
| `POST` e `GET /tvs/{id}/share-links`, `DELETE /tvs/{id}/share-links/{linkId}` | não existiam | conta dona; criar pede confirmação |
| `POST /share-links/accept` | não existia | conta com o módulo, com o segredo do link |
| `POST /adb/rebind` e `/livre*`, menos `/livre/sleep` | administrador que vê a TV | conta dona |
| `POST` e `PUT /layout` | administrador dono da TV | conta dona |
| `POST /livre/sleep` | `tv:control`; só o administrador instala o launcher | `tv:control`; só a conta dona instala o launcher |
| `GET /tvs` | TVs que a conta vê; o PC só para o administrador | TVs que a conta vê; o PC só nas próprias |
| `PUT /config/agent` (TV padrão) | administrador que vê a TV, passkey | administrador dono da TV, passkey |
| Uso da TV: estado, teclas, texto, atalhos, energia, limpeza, permissão, parear | permissão e TV visível | igual |
| `GET /tvs/nearby`, `POST /tvs/nearby/select`, `GET /config/agent` | PCs da própria conta | igual, mais os compartilhados e livres (etapa a) |
| `GET /config`, `/tvs/access`, `/commands/recent`; `/siri/tokens` | administrador | igual: são da instalação ou da conta |

**f. TV padrão por conta (ponto 4).** A escolha passa a ser guardada por conta, começando pela padrão global para quem a
vê. A coluna `is_default` fica até a etapa ser confirmada. A recusa de excluir a TV padrão (`ManageTvs.cs`) passa a
permitir que o dono exclua a própria TV, mesmo sendo a única.

- Conferir: cada conta abre na TV que abria antes; mudar a padrão de uma conta não muda a das outras; uma conta com uma
  TV só consegue excluí-la.
- Desfazer: voltar a versão, que volta a ler `is_default`. As escolhas por conta se perdem.
- **Parte 1, a API: feita** (`Tv/Features/Tvs/ChooseDefaultTv.cs`, tabela `tv.tv_account_defaults`). Falta a tela (parte 2).
  - `PUT /tvs/{id}/default` guarda a escolha da conta com o módulo da TV, sem confirmação, para uma TV própria ou
    compartilhada. A TV que a conta não vê responde 404.
  - **`isDefault` continua sendo a TV padrão da instalação.** A web usa esse campo como chave das preferências e dos layouts
    salvos, e mudar o sentido dele os trocaria de lugar. A escolha da conta sai em `isAccountDefault`, verdadeiro em uma TV
    só: a escolhida ou, sem escolha, a que a conta abre.
  - **Nenhum dado foi copiado.** Sem `tvId`, a conta abre na TV que escolheu, se ainda a vê; senão, na padrão da instalação, se
    a vê; senão, na primeira por nome. Quem nunca escolheu abre na mesma TV de antes. Retirar a pessoa da TV apaga a escolha.
  - **A padrão da instalação passa para a TV mais antiga que sobrar** quando é excluída, na mesma transação. Sem nenhuma TV,
    não há padrão: `GET /config` responde sem TV, e o próximo PC aprovado ou `PUT /config/agent` cria a nova.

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
- **Com quem compartilhar (decidido e feito na parte 2 da etapa e).** O dono compartilha por um link de uso único que a outra
  pessoa aceita, e a lista de contas nunca aparece. Só o administrador lista contas (`GET /guests`).
- **Confirmação do convidado (decidido).** Renomear e ajustar a própria TV não pedem confirmação, como renomear o próprio
  PC. Adicionar, mover, excluir e mudar membros pedem a senha. O administrador segue com a passkey em todas elas.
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
