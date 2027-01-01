# Family and guests: one way to give what is connected

A plan, with no product code. The goal: who connected a TV, a PC, an air conditioner or a shopping list gives it to the family once,
and to a guest for a limited time, on the same screen for every module, with less code and fewer screens than today. The decision is
in [ADR 0058](../../adr/0058-familia-e-convidados.md), with what was refused, and the ADRs win if they differ. Lines were counted on
`develop` on 27 December 2026, without tests unless it says so. Paths start at `apps/api/src/Modules/` or `apps/web/src/app/`. Nothing
here was timed: costs are counts of queries read in the code.

## The answer in short

1. **Identity already has the family.** `Household`, its members and its invites exist, with routes and audit, and no screen and no
   module use them. They gain an end date, a list of what is shared, and a port that modules ask.
2. **Nothing is copied to the modules.** Each check asks what the account received and until when, from the memory that already
   answers for permissions. An end needs no job: at that instant the answer changes.
3. **Three screens replace ten:** the sheets of the TV and of the PC, the people of the list, the tab "Convites", "TVs por Pessoa",
   the TVs in the page of a person and four pages that accept. About 7,100 lines go away and about 3,000 come in.

## Today

| Way | Tables | Routes | Screens and their words | Time limit | Lines: API, web |
|---|---|---|---|---|---|
| Invite for a new account | `identity.guest_invites`, `user_grants` | `/identity/guest-invites`, `/accept` | "Convidar Alguém", "Permissões", "Criar Conta" | Link 7 days; access none | 735; 954 to accept, and about 730 of the 2,467 of "Pessoas" |
| Household | `identity.households`, `household_members`, `household_invites` | `/identity/household/*` | None | Link 24 h; access none | 833; 0 |
| TV | `tv.tv_members`, `tv_share_links`, `tv_member_removals`, `tv_member_opt_outs` | `/tv/tvs/{id}/share-links`, `/members`, `/tv/share-links/accept` | "Quem Usa Esta TV", "Uma TV para Você", "TVs por Pessoa" | Link 48 h; access none | 817; 1,975 |
| PC | `devices.pc_members`, `pc_share_links`, `pc_member_shutdowns` | `/pc/pcs/{id}/share-links`, `/members`, `/membership`, `/history`, `/pc/share-links/accept` | "Compartilhar", "Quem usa este PC", "Um PC para Você" | Link 48 h; access none | 1,387; 1,606 |
| Shopping list | `shopping.groups`, `members`, `group_invites` | `/shopping/group/invites`, `/members`, `/leave` | "Quem Divide a Lista", "Convite para as Compras" | Link 7 days; access none | 651; 603 |

The air conditioner has none: its module is not on `develop`. No way has an end for the access. A person can leave a PC, a list and a
household, and cannot leave a TV. How each check happens:

| Moment | Permission of the module | The thing itself |
|---|---|---|
| A request | `IAccessGrants.HasAsync`: memory for 30 s, then one query with the permissions and the limits of use | TV: two queries, the PCs of the account and the TV (`TvSelectionService`). PC: a list kept for 5 s (`PcAgentResolver`). List: one query (`ShoppingGroupService`) |
| An open stream of the TV | The same, every 15 s | The same two queries, every 15 s |
| A direct channel | At the offer, and when `IUserAccessListener` warns of a change | `PcRtcRights` at the offer and when the agent comes back. The channel lives 15 minutes at most |

## What stays, what is unified, what goes away

**Stays.** Who owns each thing (ADR 0043, 0050), the scopes of a PC and its routes that refuse by default, the closing of channels and
held keys, the limits of use and who administers people (ADR 0051), the permissions of each account for its own things, the unit of
the shopping list (its group), and "Pessoas" for pause, removal, limits and activity of an account.

| Repeated part | Copies today | After |
|---|---|---|
| Secret of a link and its hash | 4: `SecretTokens`, `TvShareLinks`, `PcSharing`, `ShoppingInvites` | `SecretTokens`, inside Identity. Nothing moves to `BuildingBlocks`: no other module makes a link |
| Acceptance: claim once, refuse a link older than a removal, one answer for all refusals | 5 | 1, `HouseholdService.AcceptAsync` |
| List of who uses it, removal, leaving | 4 lists, 4 removals, 3 ways to leave | 1 of each |
| The page that accepts, and the secret kept while the person signs in | 4 pages, 2 keepers | 1 page, 1 keeper |
| Words | "Remover Acesso", "Tirar", "Tirar o Acesso", "Compartilhar", "Convidar", "Adicionar" | "Convidar", "Pausar", "Remover", "Sair" |

| Lines that go away | API | Web |
|---|---|---|
| TV: links, change of members, opt-outs, delivery of the invite; its sheet, list, page and "TVs por Pessoa" | about 730 | 1,975 |
| PC: links, members and their routes; its sheet, link and page. The history and the 294 lines that choose a PC stay | about 660 | 1,312 |
| Shopping: links, adding, leaving, moving between groups; its people and page | about 570 | 603 |
| Identity: the invite with permissions and TVs, the transfer of a household; the tab "Convites" | about 560 | about 730 |
| **Total: about 7,100** | **about 2,520** | **about 4,620** |

New code is estimated at 3,000 lines (Identity 900, modules 950, web 1,150), so about 4,100 fewer. Whole files were counted; "about"
marks files that go in part. Close to 5,900 lines of tests of those files go or are rewritten.

## The model

| | (a) One membership with `until`, asked at the check | (b) Rows copied to each module by an event |
|---|---|---|
| Queries of a request | None more: what was received is read in the query of the permissions and kept with it. TV stays at two | None more |
| Key of the TV through the cloud | Two queries, as today, plus a lookup in memory. Once in 30 s the query of the permissions reads two more tables | Two queries, as today |
| Key through a direct channel | None, as today | None |
| Writing | One row, whatever the number of things | People times things, through the outbox, in each module. A new TV needs another event |
| The end | Exact in every instance: `now < until` at each check, also on what is in memory | A job that wakes the database, deletes rows and warns; until it runs, access goes on |
| A change by hand | At once in the instance that did it, up to 30 s in another, as permissions today | When the outbox delivers it |
| Migration | One in Identity, additive | One in each module |
| Rollback | Previous version ignores the new tables; the old rows still serve | Copied rows go on giving access and have to be found and deleted |
| If Identity cannot be read | Nothing received is given, as permissions today | The rows still answer |

**Chosen: (a).** (b) is what `GuestInviteTvsShared` does, and it is where the opt-outs, the removals and the repeated delivery come
from. Its one advantage, answering without Identity, is worth nothing here: the permission already needs it.

### Tables, all in `identity`

| Table | Change |
|---|---|
| `households` | Unique `owner_user_id` while not deleted: one family for each holder |
| `household_members` | New `kind` (`family`, `guest`), `until`, `length` (the choice made) and `paused_at`, all but `kind` nullable. The unique index on `user_id` becomes a common one: an account has its own family and is in others |
| `household_invites` | New `kind`, `length`, `until` (only for a fixed day) and `shares` (JSON) |
| `household_shares`, new | `household_id`, `user_id` (null: the whole family), `module`, `item_id` (null: everything of the holder, also what comes later), `scopes`, `granted_by`, `granted_at` |

A member of kind `family` gets the rows of the family. When a person has rows of their own **for a module**, those replace the ones of
the family in that module; a row with no scopes means "nothing of this module". A `guest` gets only their own rows.

### Ports, in `Identity.Contracts`

| Port | Who implements | What it says |
|---|---|---|
| `IFamilyAccess.ReceivedAsync(userId, module)` | Identity | What the account received and is in force: holder, item or all, scopes, `until` |
| `IShareableThings` | Each module | The things of an account, by id and name: for the choice on the screen and to check the owner when it is saved |
| `IUserAccessListener`, new kind `ThingsChanged` | Each module that keeps something open | Check again what this account has open |

A module without `IShareableThings` is not offered. The module always confirms, in its own tables, that the thing **still belongs to
the holder**: a TV that changed owner stops being shared with nothing to clean.

### Permissions

- What is received carries its permission: a TV brings `module:tv` and, by its scopes, `tv:control`, `tv:power` and `tv:launch` (the
  screen gives the three together); a PC brings `module:pc` and, with the scope, `pc:screen`; a list and a unit bring their module.
  `HasAsync`, `GET /me` and the limits of use see them, so the app published today opens the module by itself.
- They serve **only the things received**. For any other thing, the permission of the account decides, as today. Each module checks it
  where it chooses the thing, in one place.
- Using something of one's own, and giving it, needs the permission stored in the account (`HasOwnAsync`, new). So does connecting it,
  except a computer, which every active account may connect.
- A holder gives only modules stored in their own account, so nothing received is given again. Losing the module takes it from the
  family. A holder who is paused goes on giving; one whose account was removed does not, and the family ends.
- Files, unlocking, names, pairing and removal are never shared. No answer has a password, a token or an account of the holder.
- "Pessoas" goes on reading and saving only what is stored in the account. Zero minutes closes the TV or the PC for a person, whoever
  gives it; pausing the account closes everything.

### The end, in what is open

| What is open | How it stops |
|---|---|
| Requests | The next one is refused: 404 for the thing, 403 when no other thing of the module is left |
| Stream of the TV | Up to 15 s later, at the check it already makes |
| Direct channel | It is offered for the shorter of 15 minutes and the time left, so the agent closes it even without the API. Under 30 s, the minimum of the contract, there is no offer and the cloud carries the commands |
| A shutdown left counting | One that would happen after `until` is refused for the PC; for the TV the access is checked when it fires |
| The TV carried by the phone | `GET /tvs` brings `until`; the app stops there and forgets the TV. One point for the owner |
| The shopping list | The next synchronization opens the person's own list |
| Anything, when a person pauses, removes or reduces | At once: `ThingsChanged` goes out, and `PcRtcRights`, the rule of the offer, says which channel closes |

## What exists today: nobody loses access, and nobody gets more

1. **Until request 7,** the rows of `tv_members`, `pc_members` and `shopping.members` go on being read, side by side with the family,
   and the old routes and links go on working. "Família" shows those people under "De antes", by the old routes.
2. **Request 7 starts after 30 days in which no older app created a link by the old routes.** By then every old link has expired: they
   live 7 days by default, 30 at most. No published screen calls `/household`, so its routes can change now.
3. **The conversion** runs in the application, by the ports, since no module reads the tables of another. For each holder it creates
   "Família" if there is none, and each person enters as a guest "para sempre" with exactly the things they have and what the account
   can really do with each one today. Who already receives the same is skipped. Running it again changes nothing.
4. **The old row stays, marked `converted_at`,** and is no longer read. Removing or reducing the person deletes it, by the event
   `HouseholdMemberRemoved`, which exists, or by a new one for a change. So a rollback gives nothing back to who was removed.
5. **Some rows are not converted** and are still read: those whose holder was removed, and those that let a person pair again the TV
   they connected (`connected_on`).

**The list when a person has one of their own.** The family's opens by default and their own is kept as it is, one touch away ("Abrir
a Minha Lista"). Each write sent by the app says for which list it was made, and the server refuses it with `membership_changed` in
another one: an item written offline never lands in the wrong list.

## The screens

Three, for who holds and who receives. "Família" is a row of Configurações, open to every account. "Compartilhar" in the menu of a TV,
a PC, a unit and in the list opens the second one with that thing chosen; no sheet of a module is left.

```text
 1. Família                       2. Convidar / a pessoa           3. Entrar
+----------------------------+   +----------------------------+   +----------------------------+
| <  Família                 |   | x  Convidar                |   |                            |
|                            |   |                            |   |   Família da Avó           |
| A FAMÍLIA USA              |   | QUEM                       |   |                            |
| TVs, Ar e Compras   Mudar  |   | (o) Família  ( ) Convidado |   |   Você vai usar            |
|                            |   |                            |   |   TVs, Ar e Compras        |
| PESSOAS                    |   | O QUÊ                      |   |                            |
| Filha                    > |   | Todas as TVs          [x]  |   |   Até domingo, 23h59       |
|  Tudo da família           |   |   Escolher TVs           > |   |                            |
| Visita                   > |   | Todos os PCs          [ ]  |   |  [       Entrar        ]   |
|  TV da Sala                |   | Ar da Sala            [x]  |   |                            |
|  Até hoje, 18h   [+ 1 dia] |   | Lista de compras      [x]  |   |  Já tem conta? Entre nela. |
|                            |   |                            |   |  Não tem? Crie aqui.       |
| VOCÊ TAMBÉM ESTÁ EM        |   | ATÉ QUANDO                 |   |                            |
| Família do Irmão    Sair   |   | [Para sempre           v]  |   |                            |
| [       Convidar        ]  |   | [      Criar Link       ]  |   |                            |
+----------------------------+   +----------------------------+   +----------------------------+
```

- **The most common case is two touches:** "Convidar", then "Criar Link". It starts with "Família", what the family already uses and
  "Para sempre". The first time, everything the holder has comes chosen, except the PCs. When there was no recent confirmation, the
  password or the passkey is asked once more.
- **After "Criar Link"** the same screen shows the QR code and "Enviar" ("Serve para uma pessoa e vale 48 horas.").
- **The person is the second screen** with the name as title, the same three choices, "Pausar" and "Remover". Changing a choice of
  someone in the family says "Só para esta pessoa"; "Voltar ao da Família" undoes it.
- **"Até quando"** for a guest: "Horas" (from 1 to 12, starts at 3), "1 dia", "Fim de semana", "1 semana", "1 mês", "Escolher o dia",
  "Para sempre". Choosing "Convidado" starts at "1 dia". A person of the family can have an end too. A PC also asks for "Ver a tela"
  and "Desligar".
- **"Entrar"** needs one touch with an account. Without one, e-mail and password on the same page. It then opens the only thing
  received, or the Início. Who receives sees "Até domingo, 23h59" under the name of the thing, and "Sair" in "Família".
- Other words: "Este link não vale mais. Peça outro a quem convidou." "Remover esta pessoa? O acesso para agora." "Sair desta família?
  O que é seu continua com você." "Seu acesso acaba às 18h." "Seu acesso acabou. Peça mais tempo a quem convidou."

## The rules

- **The end comes from the server.** The app sends a choice (`hours` with a number from 1 to 12, `day`, `weekend`, `week`, `month`,
  `forever`) or a day, never an instant. An `until` in a request is refused.
- **Clocks.** Only the UTC clock of the server counts. Hours, one day and one week are fixed lengths from the acceptance; one month is
  the same day of the next one. Weekend and a chosen day end at midnight in the time zone of the holder, and a link still waiting then
  is over. The instant of the end is already out. A chosen day is at most one year ahead.
- **Extending** repeats the choice made (`length`) from the later of now and the present end, in one touch and with no confirmation,
  never beyond two lengths from now. "Para sempre", another choice and more things ask for confirmation. A chosen day extends by one
  day. After the end it asks for confirmation, and the guest can be brought back for 30 days.
- **Confirmation** as today: passkey for the administrator, password for the others, who gain the actions of the family. Taking away,
  pausing and leaving ask for nothing.
- **Audited**, by id and never by name: the family, each invite, what changed and for whom, extended until when, paused, resumed,
  removed, left. The end by time leaves no line of its own: the last line says until when. Each module goes on recording commands with
  the account that sent them, and the holder of a PC goes on seeing its history.
- **A guest cannot** invite, give what was received, connect in the name of the holder, rename, move or remove a thing, see the other
  people, or change their own end. A person of the family sees the names. Who has no end can still connect a TV through a shared PC
  that has none (ADR 0043).
- **Numbers**, all options: 20 people in a family (8 today), 10 families for a person, 5 links waiting, one person for each link, 48
  hours, 200 shares in a family. An ended guest is deleted after 30 days, in the daily cleaning that exists.
- **New accounts.** A link also serves who has no account. The new one is born with the permissions to use a PC and a TV of its own
  (`Households:NewAccountPermissions`: the PC with its screen, the TV with control, power and launch; an empty value = none), which open
  nothing of anybody else, and appears in "Pessoas". They are not given when a computer is connected: that would give back what the
  administrator took away. An account that already exists does not change.
  Who is neither the owner nor an administrator of people creates at most 5, and one option turns that off.
- **The notice before the end** is in the app, on both sides: from the last tenth of the time, never less than 10 minutes nor more
  than one day. There is no push notification today.

## The requests to build

Seven, in order. Each leaves `develop` working, and nothing is seen by a person before request 6. **2, 3, 4 and 5 can run at the same
time,** after 1: they touch different modules. They share only generated files (`contracts/http/openapi.json`,
`core/api/generated/schema.ts`): who enters later generates them again.

**1. The family in the API, with the end of the access.** Large. Alone: the others need it.
Files: `Identity/Domain/Household.cs`, `Features/Households/`, `Security/AccessGrantsService.cs`, `Identity.Contracts/`,
`BuildingBlocks.Web/Authentication/AccessGrants.cs` and `StepUp/StepUp.cs`, one migration `AddFamilyShares`, and `IAgentDirectory` of
Devices, which starts to answer for several accounts in one query.
Tables: the four above. Routes in `/identity/household`: `GET` with the own family and the others; `GET /things`; `PUT /shares`;
`POST /invites` with `kind`, `length` and `shares`; `POST /invites/accept-new`; `PUT /members/{userId}` for what and how long;
`POST /members/{userId}/extend`, `/pause` and `/resume`; `POST /{id}/leave`. `POST /owner` goes away.
Tests first: at `until` minus one second the access is there and at `until` it is not, with the answer in memory; a client `until` is
refused; the weekend across a change of summer time; an account with its own family inside two others; the rows of a person replace
those of the family only in that module; a removed person does not return by an older link; a received module is not given again; the
limits of use close a received module; the list of "Pessoas" does not show or save received permissions; one query for the
permissions, as `ReadRouteCommandsTests` counts.
Risk: high, since every permission passes here. Undo: `Modules__Identity__Households__Shares=false` gives nothing by the family; the
migration only adds columns and loosens one index, and nobody is in two families before request 6.

It entered in two parts, both on `develop`. **The first:** the tables, `IFamilyAccess`, `IShareableThings`, `HasOwnAsync`,
`ThingsChanged`, the reading inside the query of the permissions, the option `Households:Shares` (on by default) and `IAgentDirectory` for
several accounts. **The second:** the routes above, the limits, the new accounts, the cleaning and the confirmation with the password. A
share is accepted and received only while its module registers an `IShareableThings`; none does yet, so `GET /things` is empty until
requests 2 to 5.

What the routes settle, where the rules left a choice:

- The choice is one text, the same that is stored: `hours:3`, `day`, `weekend`, `week`, `month`, `date:2027-01-31` or `forever`. Any other
  field in the body, as `until`, is a 400.
- `PUT /shares` and `PUT /members/{userId}` ask for the confirmation (`step-up-required`) only when they give more than before: another
  thing, the family in place of the guest, or an end later than what "extend" already reached. Resuming asks for it always; removing,
  pausing and leaving never do.
- "Extend" answers 409 when the end is already two lengths from now. A chosen day counts as a length of one day, so it is extended only
  near its end.
- `Households:MaxNewAccounts` is both the limit of 5 and the option that turns new accounts off (0). A holder whose account is paused goes
  on giving, but their links create no account.
- Who ended keeps no place in the family and needs one to be brought back; it counts among the 10 families of the person until they leave
  or the cleaning. Who is paused keeps both.
- The cleaning also deletes a person of the family whose end passed 30 days ago, not only a guest: `Households:ReturnDays`.
- A guest, and who is paused or ended, sees the holder and themselves; the people of the family see the names, and only the holder sees
  the kind, the end and the shares of the others.

**2. The TV.** Medium.
Files: `Tv/Features/Selection/`, `Adapters/TvOwnership.cs`, `Adapters/TvDirectChannels.cs`, `Features/Events/`,
`Features/PowerSchedule/`. No table. `GET /tv/tvs` gains `until` and `sharedBy`. In the web, only `tv/data/transport/phone-tvs.ts`,
which stops at `until`.
Tests first: a TV connected later appears with no action; a TV that changed owner disappears; `tv:power` received for one TV does not
turn off another; the stream ends within one check; a key is still two queries.
Risk: medium, the path of every key. Undo: the module stops asking, `Modules__Tv__Family=false`.

**3. The PC and the direct channel.** Medium.
Files: `Devices/Features/PcControl/PcAgentResolver.cs`, `PcRtc.cs`, `PcRtcScopes.cs`, `PcRtcRevoker.cs`, `Features/PcSharing/` (what
ends, the shutdowns), `Adapters/EfAgentDirectory.cs`. No table. The list of PCs of `/pc` gains `until`.
Tests first: a channel offered with 4 minutes left lives 4 minutes; with 20 seconds left it is refused and the cloud carries; losing
only the TV reopens the channel with the PC; files refused for who received; a shutdown after `until` refused; the own PC still wins
when none is named.
Risk: high, a PC reaches a lot. Undo: `Modules__Devices__Family=false`.

**4. The shopping list.** Medium.
Files: `Shopping/Features/ShoppingGroupService.cs`, `ShoppingWriter.cs`, `ShoppingReads.cs`, one migration; in the web,
`shopping-store.ts` and its transport. Table `shopping.open_lists` (`user_id`, `holder_id`), only for who chose another list than the
default. Routes: `PUT /shopping/group/open`; the writes accept the group they were made for.
Tests first: who enters sees the list of the family and their own stays whole; who leaves returns to it; an operation written for one
list is refused in the other; a write that waited for the lock after the end is refused.
Risk: medium, offline writes. Undo: `Modules__Shopping__Family=false`; the own lists were never touched.

**5. The air conditioner.** Small. It replaces request 2 of section 6 of [air-conditioner-pairing.md](air-conditioner-pairing.md): no
links, no members and no `share-links` routes in the module. It starts when the module is on `develop`, and may come after 6.
Files: the module `Climate`, where it finds the units of an account. No table and no new route: the list of units gains `until` and
`sharedBy`.
Tests first: who received commands the unit by the connection of the holder; no answer has the token or the id of the maker; who
received gets 404 when changing the connection; an ended guest gets 404; a unit of another account, as one that does not exist.
Risk: low. Undo: remove its `IShareableThings`.

**6. The three screens, in the place of the ones of today.** Large. Alone, after 1 to 4.
Files: new `modules/family/` (page, person, API), `core/auth/accept-invite*` as the single page that accepts, `settings.routes.ts`,
`settings-entries.ts`, the entries "Compartilhar" of each module. Deleted: the web lines of the table above. The old addresses
(`/tv/convite`, `/pc/convite`, `/compras/convite`) lead to the single page, which tries the old route for an old link.
Tests first: two touches to a link; the secret leaves the address and is never stored; each choice sends a code and not an instant; "+
1 dia" sends one request when touched twice; the notice before the end; every width from 360 px in one line.
Risk: medium, many screens at once. Undo: go back one version; the old routes are still there.

**7. Conversion, and the old code out.** Large. Alone, with 6 published for 30 days.
Files: `Identity/Features/Households/` (conversion), the sharing of `Tv`, `Devices` and `Shopping`, the guest invites, one migration
in each module for `converted_at`. The old routes and the group "De antes" go away; a page of request 6 still open reads the 404 as
"nobody".
Tests first: `GET /tv/tvs/access`, the list of PCs and the open list of every account are the same before and after; twice changes
nothing; removed after the conversion and back to the previous version, the person stays out.
Risk: high, real access of real people. Undo: the previous version, with `Modules__Identity__Households__Convert=false` if the new one
returns; it reads the old rows. The tables are dropped in a later version.

## The use of a member, for the head of the family

Decided in [ADR 0064](../../adr/0064-uso-de-um-membro-para-a-cabeca-da-familia.md). **A is built in the API; B is not.** Two requests, in
order, outside the seven above. "Head" is the account that holds the family.

**A. The reading.** Medium.

| Route | Who | Answer |
|---|---|---|
| `GET /identity/household/members/{userId}/usage` | The head of that family | Time by day and module, devices and last activity, only of the things of the head |
| `GET /identity/household/members/{userId}/activity?cursor=&limit=` | The head of that family | `AuditPage`, without address and browser; 50 lines, 200 at most |
| `GET /identity/me/usage` | The account itself | What it has today, and a new list `families` with the numbers each head sees |

Files:

- `UniOver.SharedKernel/Usage/IUsageTimeSource.cs` and `Audit/AuditRecord.cs`: both readings receive the ids of the things; null = all, as
  today. An empty list gives nothing and makes no query.
- `Tv/Audit/TvUsageTimeSource.cs`: the filter goes after the channels are joined with their openings and the joined records are translated.
  `IShareableThings` also returns the id of a joined record, so the ids asked for are translated in the same way.
- `Devices/Audit/PcUsageTimeSource.cs`: the filter goes on the memory and on the table.
- `Tv/Audit/TvAuditSource.cs` and `Devices/Audit/DevicesAuditSource.cs`: the filter goes in the query, before the limit, and only for lines
  where the person acted. A removed TV is no longer of the head, so its lines, the permanent one of the removal included, are left out. So
  is the note of the daily limit of the trail, which counts the whole account.
- `Identity/Features/UsageTime/UsageTimeReader.cs`: the part that turns stretches into days is used by both panels. One reader for a family
  and a member serves the route of the head and `/me/usage`, so the numbers cannot differ.
- `Identity/Features/Households/`: the routes, and the check of head and member in the database. `IFamilyAccess` does not serve here: it
  leaves out who is paused.
- `contracts/http/openapi.json` and the generated `schema.ts`. No migration.
- `apps/web/src/app/core/telemetry/telemetry-routes.ts`: the two routes, which `scripts/check-registries.mjs` asks for. **Still
  to add**: until then the telemetry of the web names them `:x`.

Tests first: the head sees a member; a member of two families, each head with only their own things; the TV of the member never appears, also
with the same name as one of the head; use before joining is left out; a paused member is seen; a former member, a guest whose access ended,
another member and a people manager without the family get the same 404 as an unknown id; an anonymous call gets 401; the numbers are the ones of
`/me/usage`; the limits of the page, and no empty page before the last line; no address, no browser, and no field of the limits of the account.
Risk: medium, it shows what a person does to another. Undo: take out the two routes; nothing is stored.

**B. Limits and extra minutes.** Large, after A. One table in Identity for the limit and one for the extra minutes, by family, member and
module. The check goes where `IFamilyAccess` answers, and closing warns what is open by `IUserAccessListener` with `ThingsChanged`.
Tests first: the limit of a family leaves the things of the member and of another family open; the stricter of two limits wins; extra minutes do
not pass the limit of the account, and end with the day.
Risk: high, it closes access. Undo: an option that stops reading the limits of the families.
