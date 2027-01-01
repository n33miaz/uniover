# 0061. A TV pareada pelo celular também funciona por um PC ligado

- **Status:** Proposto (decisão 1 substituída por [0062](0062-tv-permission-from-the-phone.md))
- **Data:** 31/12/2026

## Contexto

Uma TV pareada só pelo app fica na conta sem PC (`appOnly`, [ADR 0047](0047-tv-pelo-proprio-celular.md)). No navegador
ela dizia apenas "Só pelo app Android", mesmo com um PC da conta ligado ao lado dela. O app precisa continuar
bastando sozinho, e a web precisa funcionar quando há um PC ligado que alcança a TV.

O limite é físico: um PC só controla uma TV da rede em que ele está. Um PC em outra casa não a alcança.

O que já existe e serve aqui: o PC procura as TVs da rede dele (`tv.discovery.v1`), passa a controlar a escolhida
(`tv.select.v1`) e pede o aceite (`tv.permission.v1`, `tv.pair.v1`). A API só deixa procurar nos PCs que a conta pareou
ou num compartilhado e livre ([ADR 0043](0043-de-quem-e-a-tv.md)).

## Decisão

1. **O PC é um segundo caminho, com pareamento próprio.** Ele pede o próprio aceite à TV. O segredo do celular não sai
   do celular. Se um dia uma família exigir que um segredo viaje, ele vai selado para aquele PC, a API nunca o lê, e isso
   pede outro ADR ([ADR 0059](0059-aspirador-pelo-agente.md) descreve essa entrega).
2. **Quem responde se alcança a TV é o PC.** A web pergunta a um PC ligado quais TVs ele vê. Rede pública igual não prova
   nada. Se nenhum a vê, a tela diz que é preciso um PC ligado na mesma rede da TV e não promete mais que isso.
3. **Quem pode.** Valem as regras de hoje: a conta conecta pelos PCs que pareou ou por um compartilhado e livre. Quem
   recebeu a TV compartilhada a usa pelo caminho que existir; não muda a TV de um PC alheio. Um PC controla uma TV por
   vez, e trocar a dele pede confirmação.
4. **O que a TV pede de novo:**

   | Família | O que a pessoa faz na TV |
   | --- | --- |
   | Samsung | escolhe "Permitir" uma vez; o PC guarda o token dele |
   | Android TV | digita na tela do UniOver o código que a TV mostra; o PC tem certificado próprio |
   | ADB (extra da Android TV) | aceita a depuração para a chave daquele PC |
   | Roku | nada |

5. **A pessoa diz qual é a TV.** Nem o nome nem a família juntam duas TVs.
6. **Um só aparelho liga a TV.** No app, o celular que pareou a TV vai primeiro. O PC só entra quando o app afirma que
   nada foi enviado. Com o pedido de ligar ainda aberto ou incerto, o PC fica de fora.
7. **Negociação.** Nada novo no contrato nesta fatia. Um agente sem `tv.discovery.v1` ou `tv.select.v1` recebe a resposta
   `unsupported` de hoje, e a tela o diz.

## Etapas

- **1. Conectar pela página da TV (esta fatia, conferida com Samsung).** A página da TV sem PC oferece "Conectar por um
  PC", que abre o passo a passo que já existe. A TV conectada entra na lista como a TV do PC, e o registro do celular
  continua como está. São dois registros da mesma TV.
- **2. Um registro só.** Juntar os dois com `sameAs` apaga o registro sem PC, e o celular ligado a ele esquece a TV no
  próximo contato com o servidor. Por isso a etapa tem duas partes:
  - **2a. Servidor e app (feita).** A API diz para qual TV o registro foi, e o app segue essa resposta sem perder o
    pareamento; as regras estão em "Um registro só" abaixo. A ligação entre o pareamento e a TV da conta mora no site que o
    app abre (`phone-tvs.ts`), não no código Android, que só conhece o próprio id.
  - **2b. A tela oferece a junção,** depois de o app da 2a estar no ar.
- **3. Ir direto ao PC.** Com um registro só, a página abre o controle pelo PC que já está pareado, sem passar pelo aviso,
  e pergunta sozinha a todos os PCs ligados da conta.
- **4. Android TV, ADB e Roku** conferidos em aparelho de verdade.

## Um registro só

A é o registro sem PC, e B, o do PC, que fica. O dono escolhe qual dos dois nomes fica (`nameFrom`); sem a escolha, fica o de B.

- **A junção não apaga nada.** A sai das listas de quem segue a junção e continua guardado:
  - Um app antigo do dono ainda recebe A na lista e o lê, renomeia e apaga. Pessoas, links, um PC e outra junção vão para B.
  - O pedido com o id de A não diz qual app o fez. Enquanto um app antigo do dono usou A nos últimos 14 dias, A responde a
    qualquer app do dono. O app que segue passa para B na lista seguinte.
  - A limpeza diária `tv_joined` apaga A quando nenhum app antigo o recebeu por 14 dias e B já respondeu a um comando.
  - Apagar B apaga A. As chaves da Siri e o tempo de uso de A aparecem com o nome de B.

- **Para onde foi.** `tv.tv_joins` guarda A, B e o nome que A tinha, na mesma transação da junção, e some com B. `GET /tvs`
  traz em `joined` os registros que viraram uma TV da lista. Fora do caso acima, uma rota pedida com o id de A responde 404,
  com o tipo `tv-joined` e o id de B. Quem não vê B recebe o mesmo 404 de um id que nunca existiu.
- **Quem usa.** Ninguém perde nem ganha acesso à TV:

  | Quem | Antes | Depois |
  | --- | --- | --- |
  | Dono | dono de A e de B | dono de B |
  | Pessoa com o compartilhamento de A | usa A | usa B, sem administrar |
  | Convidado da família só com A | usa A, com permissões e fim | usa B, com as mesmas permissões e o mesmo fim |
  | Quem usa A e foi retirado de B | usa só A | a junção é recusada (`person-removed`) e nada muda |
  | Quem não vê nenhuma das duas | nada | nada, nem sabe que houve junção |
  | Celular que controla a TV | ligado a A | recebe B no lugar de A; o comando segue direto à TV |

  O compartilhamento da família continua guardado com o id de A. Por isso A segue na lista do que o dono pode dar, com o nome
  que tinha, e ele consegue retirá-lo.
- **O app que segue.** Antes de esquecer qualquer TV, a página troca A por B pelo `joined` da lista:
  - A ligação muda numa gravação só. Uma página morta no meio deixa A ou B, e a lista seguinte termina.
  - Se o celular também pareou B, os dois pareamentos ficam, e o mais novo controla a TV. A junção nunca apaga um segredo.
  - A TV em uso, as preferências e o que o aparelho guarda da TV Livre passam para B. O que ele já tem de B vale mais. A
    disposição e a ordem dos apps são da conta, e a junção já as leva no servidor.
  - Um 404 `tv-joined` faz o app ler a lista de novo, uma vez, no lugar de mostrar erro.
- **App que não segue.** O servidor não sabe quais celulares se ligaram a uma TV. O app que segue diz `followsJoined=true` ao
  registrar e ao listar. De cada TV sem PC fica a última vez em que um app que não disse isso a registrou ou a recebeu numa
  lista (`forgetting_app_at`), e à parte a última vez em que esse app era de outra conta (`shared_forgetting_app_at`). Enquanto
  não passam 14 dias desta (`Modules__Tv__ForgettingAppDays`) e outra pessoa alcança a TV, a junção é recusada
  (`phone-outdated`). O app antigo do dono não recusa. Um celular em dia não responde por outro.
  - Das TVs que já existiam não se sabe de quem era o app: a coluna nova começa com a hora da outra.
  - As TVs que já existiam começam com a hora da migração.
  - A coluna `phones_follow` fica no banco, sempre falsa, para a versão anterior da API, que assim recusa a junção. Ela sai
    numa versão seguinte.
  - Todo pedido da lista conta, também o de telas que não ligam pareamento nenhum. Uma tela do app que lista sem o aviso
    recomeça os dias.
  - Custo aceito: um celular que fica mais que isso sem abrir o app, com a página antiga guardada, pareia a TV de novo.

## Consequências

- Na web, quem tem um PC ligado na rede da TV passa a controlá-la depois de um aceite. O app não muda.
- Até a etapa 2b, a TV aparece duas vezes na lista da conta que usa os dois caminhos.
- A TV pode mostrar dois controles autorizados, o celular e o PC. Tirar um não tira o outro.

## Alternativas consideradas

- **Mandar o segredo do celular ao PC:** a TV veria um aparelho só, e a chave sairia do lugar onde nasceu.
- **Juntar as TVs sozinho, por nome ou família:** duas TVs iguais na mesma casa seriam trocadas.
- **Juntar já nesta fatia com `sameAs`:** o celular perderia o pareamento, contra a regra de o app bastar sozinho.
- **Escolher o PC pelo endereço público:** PC e TV podem sair pela mesma internet e estar em redes separadas.
