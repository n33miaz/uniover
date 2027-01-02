# contracts

Fonte de verdade entre API (C#), agente (Python) e web (TypeScript). Tipos gerados a partir daqui nunca são
editados à mão.

- `agent/envelope.schema.json`: envelope único (`v`, `id`, `type`, `source`, `target`, `ts`, `correlationId`, `body`).
  Opcionais, só nos comandos da API para o agente: `operationId` (o código do `X-Operation-Id` do pedido HTTP, um por toque; nos `pc.*` só a
  quem declara `pc.op.v1`, nos da TV e na rolagem só a quem declara `command.once.v1`; nunca no movimento do mouse), e, só nos `pc.*`, `deviceId` + `deviceName` (o aparelho do app, para o dono aprová-lo no PC, só a quem declara
  `pc.device.v1`; também na oferta do canal direto). O esquema de cada mensagem é fechado: um agente anterior recusaria o campo, por isso a
  API só o manda a quem declarou a capacidade (que o agente só declara depois de a API listá-la em `features`).
- `agent/messages/*.schema.json`: um esquema por `type`; fixa o `type` e o `body`.
- `agent/screen/messages/*.schema.json`: os objetos JSON do canal de dados WebRTC `screen`, entre o app e o PC. Vão **sem
  envelope**: o esquema descreve o objeto inteiro, identificado por `k`. Os exemplos ficam em `agent/screen/examples/`.
- `agent/secure-desktop/messages/*.schema.json`: os quadros do pipe entre o agente e o ajudante do desktop seguro, **sem
  envelope** e identificados por `op`. Não geram tipos: o broker lê com `parse_request`, e
  `apps/agent/tests/test_secure_desktop_contract.py` prende o parser ao esquema. Os exemplos ficam em `agent/secure-desktop/examples/`.
- `agent/secure-desktop/vectors/*.json`: valores fixos que duas linguagens calculam igual: a prova de desbloqueio, a prova de
  acesso à tela de entrada e o código de confiança da trava.
- `agent/prelogon/vectors/phone.v1.json`: o que o celular troca no acesso antes do primeiro logon, fora das mensagens
  `prelogon.*`. Sem esquema: os testes da API, do PC e da página leem o mesmo arquivo.
- `agent/asyncapi.yaml`: AsyncAPI 3.0; WebSocket hoje, MQTT declarado como futuro (mesmo envelope). O canal `screen` (`pcScreenData`) é a exceção, sem envelope.
- `agent/examples/valid` e `invalid`: exemplos usados pela validação (válido deve passar, inválido deve falhar). O válido se chama
  `<type>.json`; outros do mesmo tipo, `<type>--<caso>.json`.
- `agent/examples/invalid-rules.json`: por qual regra cada exemplo inválido é recusado (o campo e a palavra do esquema). Obrigatório
  nos tipos `tv.access.*`; nos outros, conferido só se o exemplo estiver nele.
- `agent/examples/files/frame.v1.json`: quadros binários do canal `files`, com os bytes que o agente e o app precisam ler e escrever igual.
- `vacuum/`: a tabela dos produtos do robô aspirador (`products.json`) e os vetores da chave selada (`seal.v1.json`); ver "Robô aspirador".
- `tv/`: os vetores da permissão da TV selada pelo celular (`seal.v1.json`) e o esquema do que vai dentro dela
  (`content.v1.schema.json`); ver "A permissão do celular no PC".
- `pc-cleanup/`: o relatório da verificação da limpeza do PC (`scan.v1.schema.json`); ver "Limpeza do PC".
- `http/`: `openapi.json` gerado pela API; não editar à mão.
- `scripts/validate.mjs`: compila os esquemas e confere os exemplos.

## Pareamento (HTTP)

`POST /api/v1/devices/pairing/start` aceita `machineHash` opcional: a identidade do PC, 64 caracteres hexadecimais minúsculos
(SHA-256 com sal do UniOver; o identificador cru da máquina nunca sai do PC). O agente só o manda à API que lista
`pairing.machine_hash` em `features`. Na aprovação, o agente antigo desligado do mesmo PC e da mesma conta é revogado e a TV
dele passa ao novo; a resposta da aprovação traz `replacedAgentId` (nulo sem troca). Regras e ameaças no ADR 0030.

## Versionamento de `type`

Formato `<area>.<acao>.v<n>`. Mudança incompatível cria um novo `type` (`.v2`); nunca altere o significado de
um `type` publicado. As duas versões convivem até o agente atualizar.
Houve uma exceção, o estado `stopped` de `pc.screen.state.v1`: ver o [ADR 0044](../adr/0044-estado-stopped-no-pc-screen-state-v1.md).

## Mensagens da TV

`agent.keepalive.v1` e `api.keepalive.v1` são batimentos para atravessar proxies que descartam conexões WebSocket
ociosas: o do agente sai a cada 5 segundos (25 nos agentes anteriores), o da API a cada `ApplicationKeepAliveSeconds`.
O corpo do `agent.keepalive.v1` pode levar `loopLagMs` (o maior atraso do laço principal do agente desde o batimento
anterior, em ms, até 600000); o agente só o manda à API que lista `agent.keepalive.loop_lag` em `features`, porque
uma anterior recusaria o batimento. O agente anuncia a capacidade `transport.keepalive.v1`; enquanto ela não
existe, a API não envia o batimento novo para preservar a compatibilidade durante a atualização.

`transport.restart.v1` é a capacidade de quem entende o fechamento `4411` (motivo `server-restart`): a API que vai parar
(troca de instância na publicação) fecha o canal com esse código para dizer "reconecte agora", e o agente volta em 0,2 a
0,5 s, com jitter, sem somar espera. A API só o usa com o agente que declarou a capacidade; para os demais mantém o
`1012` de sempre. O agente só a declara depois de a API listá-la em `features` (`GET /api/v1/devices/info`), porque uma
API anterior recusa capacidade que não conhece.

`command.once.v1` é a capacidade de quem faz um toque uma vez só. O navegador pode repetir sozinho um pedido cuja conexão acabou sem
resposta, e o segundo pode chegar por outra instância da API: os dois levam o mesmo `operationId`, e o agente, o único ponto em comum,
responde ao segundo com o resultado do primeiro (ou espera por ele, se ainda está em curso). Ele lembra os últimos 512 por 2 minutos, só em
memória. Vale para teclas, texto, clique, rolagem, abrir app e energia; uma consulta é sempre feita. A API confere a capacidade na hora em
que o comando sai: a instância recém-trocada espera o `hello` da sessão nova (até 1 s) para saber. Sem `operationId` nada muda.

`transport.swap.v1` é a capacidade de quem troca de conexão ANTES de a API sair, sem ficar fora do ar. Com a instância nova já
no ar, a que vai sair manda `api.restart.v1` com `serverInstance` (o id opaco dela, até 64 caracteres). O agente mantém a
conexão atual e tenta, a cada 0,3 a 0,6 s e por até 60 s, uma candidata na rota `.../ws/handover`, com `handover: true`, um
`instanceId` novo e `swapFrom` (o `serverInstance` recebido) no `hello`. A instância cujo id é igual a `swapFrom` recusa a
candidata com o fechamento `1012` (o mesmo de quem alcança uma instância de saída: "tente de novo") e não toca na conexão
atual; qualquer outra a promove e responde `agent.handover.accepted.v1`. Só depois dela o agente passa a usar a nova; a antiga
segue lida por até 30 s, e a resposta de um comando que veio por ela volta por ela enquanto estiver aberta. Sem troca no
prazo nada muda, e um segundo aviso durante a janela não a recomeça. O agente só declara a capacidade depois de a API listá-la
em `features`, e só manda `swapFrom` por causa do aviso.

| `type` | Direção | Corpo |
|---|---|---|
| `tv.key.v1` | API para agente | `key` (14 teclas). Segue válido e inalterado. |
| `tv.key.v2` | API para agente | `key` (as 14 do `v1` mais `MENU`, `NUM_0` a `NUM_9`, `MEDIA_NEXT`, `MEDIA_PREVIOUS`, `INPUT`) e `direction` opcional (`SHORT`, padrão, `START_LONG`, `END_LONG`). |
| `tv.key.v3` | API para agente | `key` (as do `v2` mais `INFO`, `GUIDE`, `TOOLS`, `CHANNEL_LIST`, `PREVIOUS_CHANNEL`, `EXIT`, `PLAY`, `PAUSE`, `STOP`, `REWIND`, `FAST_FORWARD`, `RED`, `GREEN`, `YELLOW`, `BLUE`, `SUBTITLE`, `ASPECT`, `SLEEP`, `E_MANUAL`) e `direction` opcional. A API só a usa para as teclas que o `v2` não tem, e o agente que a entende declara a capacidade `tv.key.v3`. |
| `tv.power.off.v1` | API para agente | `tvId` opcional: desligar de forma segura. O agente lê a energia da TV, só aperta `POWER` se ela estiver ligada e confirma o desligamento; nunca liga a TV. Responde com `command.result.v1`: `ok: true` é `off`; `ok: false` traz `error.code` `already_off`, `uncertain` (não deu para ler ou confirmar; nenhuma tecla foi repetida), `offline` ou `failed`. A API só a usa quando o agente declara a capacidade `tv.power.off.v1`; sem ela segue o `tv.key.v2` com `POWER`. `tvId` é o id opaco de `tv.discovery.v1` e só vai a quem declara `tv.power.off.target.v1`, capacidade declarada depois de a API listá-la em `features`; sem ele vale a TV que o computador controla. Com o `tvId` de outra TV que o computador já controlou, ele confere quem atende no endereço, abre uma sessão curta com a permissão já guardada dela, e a TV controlada não recebe nada. Sem permissão que sirva responde `tv_permission_needed` e não envia nada, para que nenhuma TV mostre uma pergunta; uma TV que ele não conhece responde `tv_not_selected`, e `agent_stopping` diz que ele está trocando de TV. |
| `tv.power.on.v1` | API para agente | `tvId` opcional: ligar a TV a pedido de uma pessoa. Fora da rede, o agente manda o sinal de ligar (Wake-on-LAN) e responde sem esperar a TV; na rede e lida como desligada, envia a tecla de energia uma vez e espera a confirmação. Responde com `command.result.v1`: `ok: true` é `on`; `ok: false` traz `error.code` `already_on`, `waking` ou `uncertain` (não deu para ler ou confirmar), ou o código de uma falha. A API só a usa quando o agente declara a capacidade `tv.power.on.v1`; sem ela segue o `tv.wake.v1`. `tvId` é o id opaco de `tv.discovery.v1` e só vai a quem declara `tv.power.on.target.v1`, capacidade declarada depois de a API listá-la em `features`; sem ele vale a TV que o computador controla (`agent_stopping` se ele está trocando de TV). Com o `tvId` de outra TV que o computador já controlou, o sinal de ligar vai só para o MAC dela (`waking`, `already_on`, ou `tv_unreachable` se nenhum sinal saiu) e a TV controlada não recebe nada; uma TV que ele não conhece responde `tv_not_selected`. |
| `tv.wake.v1` | API para agente | `{}`: o app está aberto, aqueça a sessão. |
| `tv.presence.v1` | API para agente | `{}`: alguém acabou de tocar na tela da TV no app (a tela, visível, manda o sinal a cada toque ou tecla, no máximo um a cada 5 s, e nunca por tempo; a API repassa no máximo um a cada 10 s por agente). É o único sinal que deixa o agente abrir uma conexão ADB nova por conta própria, e só por 60 s: tecla, texto, atalho do iPhone e desligamento agendado, sozinhos, nunca contam. A API só a envia quando o agente declara a capacidade `tv.presence.v1`. Sem resposta. |
| `tv.app.launch.v1` | API para agente | `target`: `{ kind: "package" | "link", value }`. Pacote: nome Android com pontos (até 255); link: `esquema://...` sem espaços nem controles (até 2048). |
| `tv.settings.open.v1` | API para agente | `screen`: `WIFI` (a tela de rede) ou `SETTINGS` (as configurações da TV). Lista fechada: nada fora dela chega à TV, e o corpo nunca leva uma ação livre. Só sai quando a pessoa toca no botão do app. A API só a usa quando o agente declara a capacidade `tv.settings.open.v1`, que só o agente da Android TV declara (a abertura é uma tela do Android pelo ADB), e só depois de a API listá-la em `features`. Resultado em `command.result.v1`. |
| `tv.inputs.refresh.v1` | API para agente | `requestId` (UUID gerado pela API): pede as entradas que a TV diz ter. Responde com `tv.inputs.v1` e depois `command.result.v1`. A API só a usa quando o agente declara a capacidade `tv.inputs.v1` (Roku e Android TV), e só depois de a API listá-la em `features`. |
| `tv.inputs.v1` | agente para API | `requestId`, `inputs` (até 32: `id` estável, `kind` `hdmi`, `av`, `antenna` ou `other`, `number` e `name`, o nome que a TV dá) e `current` (o `id` da entrada na tela, ou nulo quando a TV não diz). A lista só tem o que a TV disse existir: vazia quando ela não lista nenhuma. O nome nunca vai para um registro. |
| `tv.input.select.v1` | API para agente | `inputId`: um `id` de `tv.inputs.v1`. O agente relê a lista da TV e recusa (`invalid_target`) um id fora dela, sem mandar nada à TV. Resultado em `command.result.v1`. |
| `tv.state.v1` | agente para API | `power`, `volume`, `app` e `connection`. `adbPermission` é opcional (`granted`: a TV aceitou o UniOver no ADB; `missing`: o agente não consegue usar o ADB sem a pessoa pedir pelo app, e o motivo vai ao diagnóstico `adb.permission.*`; `pending`: o aviso do ADB está na tela da TV esperando o aceite) e some enquanto o ADB não disse nada. `adbPermissionReason` (opcional, só com `missing`; texto curto `[a-z_]`) diz por que falta: `tv_forgot` é a TV que recusou uma chave que já tinha aceitado, e só ele abre a folha de pedido sozinha no app. O agente só os envia depois de a API listar `tv.state.adb_permission` em `features` (uma API anterior recusaria o campo). `wakeHints` (opcional, 1 ou 2 itens, só em TV TCL): `screenless_off` é o "Screenless service" desligado (lido em `settings get secure smart_audio_switch`), e o app diz onde ligá-lo; `replug` é o Wake-on-LAN que saiu sem a TV responder, numa TV que liga sozinha quando a energia volta (`persist.tcl.powerloss`), e o app sugere tirar da tomada e ligar de novo. Some quando não há nada a avisar, e só sai depois de a API listar `tv.state.wake_hints` em `features`. `mode` é opcional (`off`, `standby` ou `sleep`, o Modo Dormir do TV Livre) e só é enviado quando observado e a API lista `tv.state.mode` em `features`. |
| `tv.apps.refresh.v1` | API para agente | `{}`: pede a lista de apps. |
| `tv.apps.v1` | agente para API | `apps`: lista de `{ package, label | null }` (até 500) e `at` (UTC). |
| `tv.apps.v2` | agente para API | Como o `v1`, mais `icon` opcional por app: `{ mime: "image/png" | "image/webp", data }` (base64, até 32768 bytes). A lista é sempre completa; app sem `icon` mantém o que a API já guarda. O `v1` segue válido. |
| `tv.text.v1` | API para agente | `text`: 1 a 200 caracteres, sem caracteres de controle. |
| `tv.watchdog.v1` | agente para API | `kind`, `severity` (`info`, `warn`, `error`), `detail` (até 200), `attempts`, `at`. |
| `tv.cleanup.v1` | API para agente | `requestId` (UUID gerado pela API): fecha os apps abertos na TV e libera memória pelo ADB, sem derrubar o controle remoto. |
| `tv.cleanup.result.v1` | agente para API | O que a limpeza fez: `requestId` (o do pedido), `closedApps`, `memoryBeforeMb`, `memoryAfterMb` e `freedMb` (inteiros, ou `null` quando a memória não pôde ser lida; `freedMb` nunca é negativo), `failedSteps` (etapas que não deram certo, como `force-stop:com.exemplo.app`) e `at`. |
| `tv.pair.v1` | API para agente | Pareamento da Android TV, em passos e só por pedido do dono. Sem `code` nem `cancel`: o agente pede o pareamento e a TV mostra um código de 6 caracteres (0-9 e A-F); responde logo com `command.result.v1`. Com `code` (6 caracteres): o agente responde `ok` assim que a TV aceita o par e só então reabre a sessão (sem tecla, sem contar como uso); o resultado da abertura chega pelo `tv.state.v1`: `not_paired` some, ou continua se a TV recusar de novo. Com `cancel: true`: o app fechou a folha e o agente larga o pareamento que esperava o código (`ok` mesmo sem nada pendente); `cancel` e `code` não vão juntos. O código nunca vai para registro, auditoria nem mensagem de erro. Erros: `tv_unreachable`, `pair_not_started`, `pair_timeout` (o código venceu), `invalid_code`, `pair_closed`, `pair_failed`, `pair_busy`, `tv_not_selected`, `agent_stopping`. `tvId` opcional, como em `tv.permission.request.v1`. Capacidade `tv.pair.v1`, só declarada depois de a API listá-la em `features`. |
| `tv.permission.request.v1` | API para agente | `tvId` opcional: pede à TV Samsung a permissão do UniOver (o aviso "Permitir" na tela da TV). O agente nunca faz esse pedido sozinho e só o leva à TV com um `tv.permission.lease.v1` valendo. Responde em até 10 s com `command.result.v1` (`ok: true` é "a TV recebeu o pedido"; erros `unsupported`, `tv_unreachable`, `tv_standby` (em espera, nada aparece na tela), `permission_refused` (a TV guarda um "Negar"), `pair_timeout` (a TV desistiu), `pair_failed`, `permission_in_progress`, `permission_screen_required`, `tv_not_selected` (`tvId` é de outra TV), `agent_stopping` (acabou de trocar de TV e reinicia)) e, no fim de um pedido que a TV recebeu, manda `tv.permission.v1`. `tvId` é o id opaco de `tv.discovery.v1` e só vai a quem declara `tv.target.v1`, capacidade declarada depois de a API listá-la em `features`; sem ele vale a TV que o computador controla. A API só a usa quando o agente declara a capacidade `tv.permission.v1`. |
| `tv.permission.lease.v1` | API para agente | `leaseId` (uma por tela) e `seconds` (0 a 120; 0 encerra): um celular da conta está na tela que avisa para aceitar o pedido na TV. Só com ela valendo o agente faz a TV mostrar um pedido (Permitir da Samsung, código da Android TV, aviso do ADB); quando ela acaba, o pedido pendente é fechado. Sem resposta. Só vai a quem declara a capacidade de mesmo nome, e o agente só a declara depois de a API listá-la em `features`. |
| `tv.permission.v1` | agente para API | `state` (`needed`: a TV não reconhece mais o UniOver e o agente parou de tentar sem pedir de novo em silêncio; `granted`: a TV aceitou) e `at`. Sai quando o estado muda e outra vez depois de cada `hello`. |
| `tv.adb.rebind.v1` | API para agente | `{}`: a pessoa confirmou no app que o aparelho que responde agora no endereço da TV é a mesma TV (trocou de Wi-Fi para cabo, por exemplo, e o MAC mudou). O agente refaz o registro da permissão do ADB para o MAC de agora (a permissão volta a `granted`, sem prova) e responde com `command.result.v1` (`ok: true`; erros `adb_identity`, `adb_unreachable`). Não conecta a nada: o pedido de permissão seguinte é o de sempre (`tv.apps.refresh.v1`). Sem este pedido o agente nunca troca o aparelho do registro, e com outro MAC no endereço se recusa a conectar (`adb_device_changed`). Capacidade `tv.adb.rebind.v1`, só declarada depois de a API listá-la em `features`. |
| `tv.discover.v1` | API para agente | `requestId` (UUID gerado pela API): procura as TVs compatíveis na rede local do computador (só leitura de identificação). Responde com `tv.discovery.v1` e depois `command.result.v1`. A API só a usa quando o agente declara a capacidade `tv.discovery.v1`. |
| `tv.discovery.v1` | agente para API | `requestId` (o do pedido), `tvs` (até 50 de `{ id, kind, name | null, controlled }`; `id` é opaco e estável, nunca o IP nem o MAC, e `controlled` diz se é a TV que o agente já controla) e `at`. Sai antes do `command.result.v1` do mesmo comando (`correlationId` = id do comando). |

### A permissão do celular no PC

As mensagens `tv.access.*` ([ADR 0062](../adr/0062-tv-permission-from-the-phone.md)) levam ao PC, selada, a permissão que uma TV
Samsung já deu ao celular, para a TV não perguntar de novo. A capacidade é `tv.access.v2`, que o agente só vai declarar depois de
a API listá-la em `features`; por enquanto ela não a lista. A `tv.access.v1` nunca foi listada e não será: o agente que só a conhece
(0.92.0) apaga pela TV, sem olhar quem deu a permissão. A API não oferece nada a ele.

| `type` | Direção | Corpo |
|---|---|---|
| `tv.access.begin.v1` | API para agente | `transferId` (UUID criado pela API), `tvId` (o id opaco de `tv.discovery.v1`) e `name` (até 60, só para a janela do PC). O agente cria o par da entrega, que vale 5 minutos e um uso, mostra o código e manda a oferta. Há uma entrega aberta por PC. |
| `tv.access.offer.v1` | agente para API | `transferId` e `publicKey` (o ponto P-256 sem compressão, 65 bytes em base64). O código não vai: só a tela do PC o mostra. |
| `tv.access.put.v1` | API para agente | `transferId`, `tvId` e `sealed` (base64, até 2.048 caracteres). O agente encerra a entrega, abre o texto, confere a TV, conecta uma vez e responde; `ok` quer dizer que a TV aceitou e a permissão está guardada e em uso. |
| `tv.access.drop.v2` | API para agente | `transferId` e `tvId`: encerra só essa entrega. Se ela está aberta, cancela; se foi ela que instalou a permissão guardada para esta TV, apaga a permissão, mesmo que o PC controle outra TV agora. Só depois responde `ok`. Qualquer outra entrega também recebe `ok` e não muda nada. A permissão que o próprio PC ganhou fica. |
| `tv.access.drop.v1` | sem uso | Só `tvId`: apagava a permissão da TV, de quem quer que fosse. A API não a manda, e o agente com `tv.access.v2` não a atende. |

A oferta sai **antes** do `command.result.v1` do mesmo pedido, com o `correlationId` igual ao `id` dele. Num erro ela não sai. Os
corpos são fechados e não têm campo para o token, o id que a TV informa nem o certificado: isso só existe em `sealed`, que a API não
abre, não guarda e não registra. O código também não tem campo, e não está em `sealed`: o que a pessoa digita fica no celular. O
servidor consegue calcular o código esperado com o que ele encaminha, e isso não o ajuda: ele precisaria de outra chave pública que
desse o mesmo código (a conta está no ADR 0062). Ninguém registra o código.

`tvId` segue a regra do `id` de `tv.discovery.v1` (8 a 64 letras, dígitos, `_` e `-`) e é opaco: ninguém supõe outro formato. As
mensagens `tv.access.*` recusam nele a quebra de linha também por uma regra à parte, porque em .NET e em Python o `$` de uma
expressão aceita uma no fim.

**A vida de uma entrega**

- O PC tem no máximo **uma entrega aberta**. Ela é da conexão em que o `begin` chegou.
- O prazo de **5 minutos** é contado pelo PC, no relógio dele que só avança, desde a criação do par.
- O `put` com o `transferId` da entrega aberta a **toma uma vez**, num passo só, antes de abrir o texto e de qualquer contato com a
  TV. Daí em diante ela não está mais aberta, mesmo que o `put` falhe. Outra tentativa começa com outro `begin`.
- Um **segundo `put`** da mesma entrega, junto ou depois, recebe `expired` e não chega à TV. Um `put` de outro `transferId` também, e
  não mexe na entrega aberta.
- Um **segundo `begin`**, para qualquer TV, recebe `busy` enquanto houver uma entrega aberta ou um `put` em curso. A entrega aberta e
  o código na tela continuam.
- O PC começa no máximo **10 entregas por hora** (padrão do agente, ajustável); acima disso o `begin` também recebe `busy`. Sem esse
  limite o servidor poderia abrir uma entrega atrás da outra à espera de um código que lhe servisse.
- Se a **conexão com a API cai** ou é trocada por outra, a entrega aberta acaba e a janela do código fecha. Um `put` já em curso
  termina e não recomeça.
- **Resposta perdida:** a API trata como `failed` ("talvez"). Nem ela nem o agente repetem o `put`. Para saber o que houve, a pessoa
  começa de novo: se a permissão ficou guardada e funciona, o `begin` responde `already_allowed`.

**A ordem do `drop`.** O agente trata as mensagens `tv.access.*` na ordem em que chegaram, também depois de reconectar, e termina um
`drop` antes de olhar a seguinte. Durante um `put`, o `begin` e outro `put` são recusados na hora; o `drop` espera e apaga o que o
`put` guardou, se foi a entrega dele. A API repete o `drop` depois de cada `hello` até o PC confirmar e, enquanto ele não for
confirmado, **não manda outro `begin`** do mesmo registro de TV a esse PC. Um `drop` repetido nunca apaga outra permissão, porque leva
o id da entrega que a instalou.

**Uma permissão por TV.** O PC guarda com ela, na mesma gravação, o `transferId` da entrega que a instalou. Um `put` aceito pela TV
substitui a anterior, de quem quer que seja; um recusado pela TV não substitui uma que ela não recusou. Uma guardada sem esse id não
é apagada por nenhum `drop`.

**`error.code`** do `command.result.v1`, que continua texto livre. `message` é uma frase fixa por código, nunca o texto de uma
exceção. Valem também os códigos gerais do agente, como `agent_stopping`. O agente monta o resultado destes pedidos só com uma lista
fechada de códigos e frases, sem `notice`, também quando dá certo; o teste disso vem com o agente.

| `error.code` | Em qual pedido | Quando | O token foi à TV? |
|---|---|---|---|
| `already_allowed` | `begin` | O PC já tem uma permissão que funciona nesta TV; nenhum código aparece | Não |
| `busy` | `begin`, `put` | No `begin`: já há uma entrega aberta ou um `put` em curso neste PC, ou ele chegou ao limite de entregas por hora. Nos dois: o PC está pedindo à TV a permissão dele. A entrega aberta de que o `put` precisa não é `busy` | Não |
| `no_screen` | `begin` | Não há tela onde mostrar o código (sem sessão, ou sessão bloqueada) | Não |
| `expired` | `put` | A entrega não está aberta: passou de 5 minutos, outro `put` já a tomou, foi cancelada (no PC, por um `drop` ou pela queda da conexão) ou nunca existiu | Não, por este `put` |
| `sealed_invalid` | `put` | O texto selado não abre, é de outra entrega, PC ou TV, ou o conteúdo foge de `tv/content.v1.schema.json` | Não |
| `tv_not_selected` | `begin`, `put` | O PC controla outra TV, ou a que responde mostra outro id ou outro certificado | Não |
| `tv_unreachable` | `put` | A TV não respondeu, e isso se soube antes de escrever o token | Não |
| `tv_standby` | `put` | A TV está em espera, e isso se soube antes de escrever o token | Não |
| `phone_permission_refused` | `put` | A TV não aceitou do PC a permissão do celular. Ela fica guardada e marcada; o agente não tenta de novo nem pede outra sozinho | Sim |
| `failed` | todos | Qualquer outra falha, inclusive a do cofre do PC e a conexão que acaba sem resposta clara depois de o token ser escrito | Talvez |

O selo é o de "A chave selada", na seção "Robô aspirador" (código, chave do AES, AES-256-GCM e ordem de `sealed`), com duas
diferenças:

- **Texto:** `uniover-tv-access-v1`, o id do agente (sem o prefixo `agent:`), `tvId`, `transferId` (UUID em minúsculas, com hifens)
  e `publicKey` como veio na oferta. A primeira linha é outra: um texto selado para um uso não abre no outro. Nenhum dos cinco valores
  pode ter `\n`, então um texto só se divide de um jeito.
- **Conteúdo:** um objeto JSON em UTF-8 com `name` (o nome com que o celular se apresenta à TV, só `UniOver Phone`), `token`
  (1 a 128 caracteres), `device` (o id que a TV informa, em minúsculas e sem `uuid:`: 8 a 64 letras, dígitos e `-`) e `certificate`
  (o SHA-256 do certificado da TV, em 64 dígitos hexadecimais minúsculos), todos texto. A ordem dos campos não importa; um campo a
  mais, a menos, vazio ou fora do limite é `sealed_invalid`. O esquema é `tv/content.v1.schema.json`.

`tv/seal.v1.json` tem os vetores, no formato dos do robô, com valores inventados, e em `contents` conteúdos abertos que devem ser
aceitos ou recusados, cada um por uma regra. O `npm run validate` refaz os dois arquivos com a mesma conta.

## Controle do PC

Só o agente que declara a capacidade `pc.control.v1` (no `agent.hello.v1`) recebe estas mensagens; ela só é declarada
quando a pessoa liga o controle no próprio PC (`pc_control` no arquivo de configuração do agente, desligado por
padrão). Todas descem da API para o agente e voltam em `command.result.v1`, exceto `pc.apps.v1`, `pc.volume.state.v1`, `pc.media.state.v1`, `pc.clipboard.v1`, `pc.device.state.v1`, `pc.power.outcome.v1`, `pc.power.lid.state.v1`, `pc.unlock.codes.v1` e `pc.unlock.result.v1`, que sobem, e `pc.pointer.v1`, que o agente executa sem responder (a API manda o movimento do mouse sem esperar resposta; uma resposta por movimento só encheria o canal). As listas de
teclas e de ações são fechadas: nada fora delas chega ao Windows, e o corpo nunca leva caminho de programa.

Com mais de um PC na conta, `pcId` diz qual atende o pedido, e só ele serve, mesmo fora do ar. Sem `pcId`, a API escolhe entre os PCs que a própria pessoa pareou, nesta ordem: o conectado; o do canal direto que este login tem aberto; o que está na mesma rede de quem pede (o mesmo endereço público no IPv4, o mesmo prefixo /64 no IPv6); o mais antigo. A rede só ordena os PCs da pessoa e nunca dá acesso ao de outra conta; sem o endereço de um dos lados, ela não conta, e sem o de quem pede o canal aberto também não. Um pedido usa o mesmo PC do começo ao fim. `GET /api/v1/pc/status` marca o PC em uso com `current` na lista `pcs`, que segue do mais antigo ao mais novo.

Com a capacidade `pc.owner.v1` (declarada só depois de a API listá-la em `features`), os comandos de mouse e teclado pela nuvem (`pc.pointer.v1`, `pc.pointer.zoom.v1`, `pc.click.*`, `pc.key.*` e `pc.text.*`) e a oferta do canal de controle (`pc.rtc.offer.v1` com o escopo `pc`) levam `owner: true` no corpo quando quem manda é a conta que pareou o PC. Para qualquer outra conta, mesmo a do administrador, o campo não vai, e a falta dele quer dizer "não é a dona": o agente nunca supõe o contrário. No canal direto vale o que a oferta disse, para tudo o que chega por ele; um comando do celular com `owner` é recusado com `invalid_message`, porque só a API sabe de quem é o PC. A marca sozinha não libera nada. Por enquanto nenhum agente declara a capacidade.

Com a capacidade `pc.mouse.v1` (declarada só depois de a API listá-la em `features`), o `agent.hello.v1` leva `pcMouse`: os ajustes do mouse do Windows, só lidos (`acceleration`, o "aprimorar a precisão do ponteiro", e `speed`, de 1 a 20). O Windows já os aplica ao movimento relativo que o agente manda; o app os mostra nos ajustes do touchpad e usa a aceleração do Windows como padrão da aceleração do app enquanto a pessoa não escolheu.

Com `agent.hello.uptime` em `features`, o `agent.hello.v1` leva `uptimeSeconds`: segundos inteiros desde que o sistema do PC ligou (até 10 anos). A API calcula "ligado desde" subtraindo esse valor do instante em que recebeu o `hello`, com o próprio relógio (o do PC pode estar errado logo depois de uma queda de energia), e guarda o resultado só em memória: ele não vai para o banco e um `hello` que só muda esse número não conta como novidade. A lista de aparelhos o mostra enquanto o agente está conectado.

Com `agent.hello.wake_mac` em `features`, o `agent.hello.v1` leva `wakeMac`: o MAC que outro PC da mesma rede mira para acordar este (ADR 0027). A API o guarda para quando o PC estiver desligado, só o manda a outro PC da mesma conta (`net.wake.v1`) e nunca o devolve numa rota nem o escreve no registro. Um `hello` sem o campo não apaga o guardado.

Com `agent.hello.startup_protector` em `features`, o `agent.hello.v1` leva `startupProtector`: o que o BitLocker pede no disco do Windows antes de ele abrir (`none`, `pin`, `password`, `usb` ou `unknown`). `none` vale também para o disco sem BitLocker, com a proteção suspensa ou só com o TPM, que abrem sozinhos. Quem lê é o serviço da tela de bloqueio, pelo resumo de `manage-bde -status`: chave, senha e ID de protetor nunca são lidos nem enviados. A API o guarda só em memória e `GET /api/v1/pc/status` o devolve em `startupProtector` a quem pode usar a energia do PC. Sem o campo (agente anterior, PC sem o serviço) vale `unknown`, e o app não mostra nada.

| `type` | Direção | Corpo |
|---|---|---|
| `pc.pointer.v1` | API para agente | `dx`, `dy` (pixels relativos, -2000 a 2000) e `scrollX`/`scrollY` opcionais (unidades de roda: 120 é um clique da roda, -1200 a 1200; sinal do Windows, positivo é direita e cima). O app soma os toques do dedo antes de mandar e o agente limita cada valor. |
| `pc.pointer.zoom.v1` | API para agente | `steps` (-12 a 12, nunca 0): zoom pela roda do mouse com o Ctrl apertado, o que a pinça do app manda. Positivo aproxima (roda para cima), negativo afasta. O agente aperta o Ctrl, gira a roda `|steps|` vezes e solta o Ctrl num lote só do sistema: o Ctrl nunca fica preso (lote aceito em parte, queda do canal direto e queda da conexão com a API o soltam); se um `pc.key.v2` `DOWN` já o segura, ele não é apertado de novo nem solto. `seq` e `epoch` como nas outras entradas da nuvem. Valida no canal direto como as demais entradas (mesma idade, taxa e fila). A API só a usa para o agente que declarou a capacidade `pc.pointer.zoom.v1` (depois de a API listá-la em `features`); para um agente sem ela o pedido volta como 409 `pc-key-unsupported`, sem enviar nada. |
| `pc.volume.v1` | API para agente | Volume absoluto: `level` (0 a 100, o volume principal do dispositivo de saída padrão em porcentagem) e/ou `muted` (liga ou desliga o mudo, sem alternar); pelo menos um dos dois, e juntos o nível entra antes do mudo. Mudar o nível não desliga o mudo. `seq` e `epoch` como nas outras entradas da nuvem; no canal direto vale a mesma validação, idade e taxa. A API só a usa para o agente que declarou a capacidade `pc.volume.v1` (depois de a API listá-la em `features`); para um agente sem ela o pedido volta como 409 `pc-key-unsupported`, sem enviar nada. As teclas relativas de `pc.media.v1` seguem valendo. |
| `pc.volume.state.v1` | agente para API | `level` (0 a 100), `muted` e `at`: o volume de agora. O agente só o manda a uma API que listou `pc.volume.v1` em `features` (uma anterior recusaria o tipo): na conexão, quando a API passa a listá-lo, depois de executar `pc.volume.v1` e as teclas de volume e mudo de `pc.media.v1`, e quando uma leitura periódica mostra que o volume mudou por fora (o teclado do próprio PC). A API o guarda em memória e o devolve em `GET /api/v1/pc/status` (`volume`, nulo enquanto não houver leitura ou com o PC desconectado). Sem resposta. |
| `pc.device.state.v1` | agente para API | `deviceId`, `state` (`pending`, `denied`, `approved`) e `at`: a decisão do dono do PC sobre um aparelho do app. A API guarda `pending` e `denied` por agente e aparelho, com validade curta, e responde 403 `pc-device-pending` / `pc-device-denied` também ao movimento do mouse (que o agente descarta sem resposta); `approved` limpa. Só vai a uma API que listou `pc.device.v1` em `features`. Sem resposta. |
| `pc.power.outcome.v1` | agente para API | `countdownId` (o `id` do comando `pc.power` que agendou a contagem), `action` (`SHUTDOWN`, `RESTART`), `outcome` (`refused`, `lost`, `cancelled`), `code` opcional e `at` (quando aconteceu): a contagem de desligar ou reiniciar não terminou no pedido. `refused`: no fim da contagem o Windows recusou (`code` é o código de saída do `shutdown.exe`, quando houve); `lost`: o agente reiniciou no meio da contagem; `cancelled`: quem está no PC cancelou no aviso da tela. A API grava `pc_shutdown_failed`/`pc_restart_failed` (ou `pc_shutdown_cancelled`) uma vez por contagem, com quem pediu quando ainda lembra daquela contagem, e devolve o desfecho por 10 min em `GET /api/v1/pc/status` (`power`) só enquanto for da contagem mais recente; uma contagem nova o apaga. Só vai a uma API que listou `pc.power.outcome.v1` em `features`. Sem resposta. |
| `pc.click.v1` | API para agente | `button` (`LEFT`, `RIGHT`, `MIDDLE`) e `action` opcional (`CLICK`, padrão, `DOUBLE`, `DOWN`, `UP`; os dois últimos são o arrastar). |
| `pc.click.v2` | API para agente | O `pc.click.v1` com `modifiers` opcionais (`CTRL`, `ALT`, `SHIFT`, sem repetir e sem `WIN`, que ao ser solto depois do clique abriria o menu Iniciar: apertados, o clique, soltos na ordem inversa, num lote só) e `gapMs` opcional (0 a 400): o intervalo, medido no aparelho, desde o toque anterior; o agente espera o que faltar desde o último clique que executou para reproduzir esse intervalo (nunca mais que `gapMs`; se o pedido chegou mais tarde, executa na hora) e assim o Windows reconhece o duplo clique mesmo com a rede irregular. `action` só `CLICK` (padrão) ou `DOUBLE`: apertar e soltar o botão (o arrastar) segue no `v1` e nunca leva modificador. A API só a usa quando o pedido leva modificador ou `gapMs` e só para o agente que declarou a capacidade `pc.click.v2` (depois de a API listá-la em `features`); para um agente sem ela o pedido volta como 409 `pc-key-unsupported`, sem enviar nada. |
| `pc.key.v1` | API para agente | `key` (Enter, Backspace, Delete, Tab, Escape, Space, setas, Home, End, PageUp/PageDown, `F1` a `F12`, `A` a `Z`) e `modifiers` opcionais (`CTRL`, `ALT`, `SHIFT`, `WIN`, sem repetir). |
| `pc.key.v2` | API para agente | As teclas do `v1` mais os dígitos `D0` a `D9` (a fileira de cima, não o teclado numérico), `MINUS`, `EQUALS`, `COMMA`, `PERIOD` (as quatro pontuações só estáveis nos layouts americano e ABNT2: em outros layouts o caractere pode mudar; o resto da pontuação sai pelo `pc.text`), `INSERT`, `PRINT_SCREEN`, `APPS` (tecla de menu), `WIN` (sozinha), `CAPS_LOCK` e os modificadores como tecla (`CTRL`, `ALT`, `SHIFT`). `modifiers` como no `v1`. `repeat` opcional (1 a 50): aperta e solta a tecla essa quantidade de vezes num lote só, com os modificadores valendo para todas. `action` opcional (`PRESS`, padrão, `DOWN`, `UP`): `DOWN` e `UP` só aceitam `CTRL`, `ALT`, `SHIFT` ou `WIN` como `key`, sem `modifiers` nem `repeat`, e seguram e soltam o modificador entre toques (o Alt do Alt+Tab). O agente guarda o que ficou apertado e o solta ao desconectar, ao encerrar e depois de 30 s sem nenhum comando `pc.*`; um `UP` atrasado nunca é recusado por idade. A API só a usa quando o pedido não cabe no `v1` (tecla nova, repetição ou segurar) e só para o agente que declarou a capacidade `pc.key.v2` (e só depois de a API listá-la em `features`); para um agente sem ela o pedido volta como 409 `pc-key-unsupported`, sem enviar nada. |
| `pc.text.v1` | API para agente | `text`: 1 a 200 caracteres, sem caracteres de controle; digitado como Unicode, então acentos e símbolos funcionam em qualquer layout. |
| `pc.text.v2` | API para agente | Editar o campo em foco numa mensagem só: `erase` (1 a 200: Backspaces), `text` (1 a 200 caracteres, sem controle) e `key` (`ENTER` ou `TAB`, a tecla apertada no fim), executados nesta ordem no mesmo toque no sistema; pelo menos um dos três. É o que a digitação ao vivo manda (a diferença do campo num pedido só). Cada Backspace e o `key` contam no mesmo limite de teclas do `pc.key.v2`. A API só a usa quando o pedido leva `erase` ou `key` e só para o agente que declarou a capacidade `pc.text.v2` (depois de a API listá-la em `features`); para um agente sem ela o pedido volta como 409 `pc-key-unsupported`, sem enviar nada. |
| `pc.text.v3` | API para agente | Igual à `pc.text.v2`, mas `text` aceita quebra de linha (LF) e tabulação: o texto colado com várias linhas chega inteiro (até 200 caracteres por pedido, em ordem) em vez de um pedido por linha. O agente aperta Enter na quebra e Tab na tabulação, cada aperto com a soltura no mesmo lote. CR e os demais controles continuam proibidos (o app troca CRLF e CR por LF). Cada LF, Tab, Backspace e o `key` contam no limite de teclas. A API só a usa quando o texto tem LF ou Tab e só para o agente que declarou a capacidade `pc.text.v3`; sem ela o app manda as quebras como `key` da `pc.text.v2`, como sempre. |
| `pc.media.v1` | API para agente | `action` (`PLAY_PAUSE`, `NEXT`, `PREVIOUS`, `STOP`, `VOLUME_UP`, `VOLUME_DOWN`, `MUTE`) e `steps` opcional (1 a 10, só para o volume). |
| `pc.power.v1` | API para agente | `action`: `LOCK`, `SLEEP`, `SHUTDOWN` (contagem cancelável no agente; ao fim, pede ao Windows sem forçar o fechamento dos programas) ou `CANCEL_SHUTDOWN`. A confirmação com a pessoa é do app e da API. |
| `pc.power.v2` | API para agente | `action`: as quatro do `pc.power.v1` mais `RESTART` (reinício com a mesma contagem do agente, sem forçar o fechamento dos programas; `CANCEL_SHUTDOWN` também o cancela), `LOGOFF` (encerra a sessão do Windows: os programas são chamados a fechar e podem pedir para salvar, e o agente cai com a sessão, só voltando quando alguém entrar de novo), `HIBERNATE` (hiberna; com a hibernação desligada no PC o agente recusa com o código `hibernation_unavailable`, sem fazer nada) e `MONITOR_OFF` (apaga a tela; qualquer toque no mouse a acende). `LOGOFF`, `HIBERNATE` e a suspensão só agem depois de o agente responder. A confirmação com a pessoa (reiniciar, encerrar a sessão, hibernar, suspender e desligar) é do app e da API; para o dono, desligar, reiniciar e encerrar a sessão também pedem a confirmação recente com a passkey. A API só a usa para as quatro ações novas e só para o agente que declarou a capacidade `pc.power.v2` (depois de a API listá-la em `features`); as quatro de antes seguem no `v1`, e para um agente sem a capacidade o pedido das novas volta como 409 `pc-key-unsupported`, sem enviar nada. `HIBERNATE` também exige a capacidade `pc.power.hibernate.v1`, que o agente só declara (depois de a API listá-la em `features`) quando a hibernação está ligada no PC (pergunta só de leitura, feita no primeiro `hello` que precisa dela e guardada até o agente reiniciar); sem ela o app não mostra "Hibernar" e a API responde 409 `pc-key-unsupported`. A conferência do agente na hora (`hibernation_unavailable`) continua, para a hibernação desligada depois do `hello`. |
| `pc.power.lid.v1` | API para agente | O que o PC faz quando a tampa do notebook fecha: `ac` (na tomada) e `dc` (na bateria), opcionais, cada um `nothing`, `sleep` ou `hibernate`; o que não vem fica como está e, sem nenhum dos dois, só lê. O agente manda `pc.power.lid.state.v1` e só depois responde `command.result.v1` (erros `unsupported`, `invalid_lid_action`, `lid_not_applied`, `lid_not_read`, `failed`). Só para o agente que declarou `pc.power.lid.v1`, o que ele só faz num PC com tampa e depois de a API listá-la em `features`. Rotas: `GET` e `POST /api/v1/pc/power/lid`. |
| `pc.power.lid.state.v1` | agente para API | `ac`, `dc` e `at`: o que vale agora no plano de energia em uso e quando foi lido; `correlationId` é o do pedido. `shutdown` pode vir do próprio Windows: o agente o conta, mas o app não o oferece. A API o entrega a quem pediu e o esquece. Sem resposta. |
| `pc.media.query.v1` | API para agente | Sem corpo: pede o que o Windows diz estar tocando (a sessão de mídia do sistema, a mesma da tela de bloqueio). Só leitura. O agente manda `pc.media.state.v1` e só depois responde `command.result.v1` (erros `unsupported`, `failed`), então quando a API vê o resultado o estado já chegou. A API só a usa para o agente que declarou `pc.media.state.v1` (depois de a API listá-la em `features`); sem ela, 409 `pc-key-unsupported`. Rota: `GET /api/v1/pc/now-playing`. |
| `pc.media.state.v1` | agente para API | `status` (`playing`, `paused`, `stopped` ou `none`, sem sessão de mídia), `title`, `artist` e `app` (até 200 caracteres cada, vazios sem faixa) e `at`; `correlationId` é o do pedido. Conteúdo da pessoa: a API o guarda só em memória, por agente, e nunca o registra nem o audita. Sem resposta. |
| `pc.clipboard.query.v1` | API para agente | Sem corpo: lê o texto da área de transferência do PC (outros formatos não passam). O agente manda `pc.clipboard.v1` e só depois responde `command.result.v1` (erros `unsupported`, `failed`). Só para o agente que declarou `pc.clipboard.v1`; sem ela, 409 `pc-key-unsupported`. Rota: `POST /api/v1/pc/clipboard/read`, auditada (sem o texto). |
| `pc.clipboard.v1` | agente para API | `text` (até 5000 caracteres, vazio sem texto) e `at`; `correlationId` é o do pedido. Pode ser uma senha: a API o entrega uma vez a quem fez aquele pedido (pelo `correlationId`) e o esquece, sem registrar, auditar nem guardar. Sem resposta. |
| `pc.clipboard.set.v1` | API para agente | `text`: 1 a 5000 caracteres, sem caracteres de controle além de tabulação e quebras de linha. Troca o texto da área de transferência do PC. Responde `command.result.v1` (erros `unsupported`, `invalid_message`, `failed`). Só para o agente que declarou `pc.clipboard.v1`. Rota: `POST /api/v1/pc/clipboard/write`, auditada (sem o texto). |
| `pc.app.launch.v1` | API para agente | `appId`: o identificador de um favorito que o próprio agente publicou. |
| `pc.apps.v1` | agente para API | `apps`: lista de `{ id, label }` (até 24) dos favoritos configurados no PC, e `at`. A lista é sempre completa; o agente a manda logo depois do `hello`. |
| `pc.rtc.offer.v1` | API para agente | `sessionId`, `sdp` (a oferta WebRTC do app, até 16 KB) e `token` (uso único, que a primeira mensagem do canal precisa apresentar) `tokenTtlSeconds` (a vida dele, contada pelo agente a partir do recebimento) e `maxLifetimeSeconds` (30 a 3600: o teto da vida do canal inteiro; a API o tira do que resta do token de acesso, então o canal nunca vive mais que a sessão que o autorizou, e o app abre outro antes do fim) e `scopes` opcional (`pc` e/ou `tv`; sem ele o canal é só do PC): o que o canal pode levar, que a API confere para a pessoa e para a TV no instante da oferta. `scopes` só vai a quem declara `tv.rtc.v1`. `ticket` (opcional: o bilhete assinado pela API, opaco para o agente) só vai a quem declara `pc.rtc.reconcile.v1`: é o que o agente devolve ao reconciliar. A oferta só vai a quem declara `pc.rtc.v1`, e a API só a envia ao agente do próprio dono do PC ou ao agente de uma TV que a pessoa pode controlar. Responde com `pc.rtc.answer.v1` (mesmo `correlationId`) e `command.result.v1`. |
| `pc.rtc.answer.v1` | agente para API | `sessionId` e `sdp` (a resposta, com a impressão digital DTLS do agente). A API a devolve ao app pela rota autenticada e não a guarda. |
| `pc.rtc.candidate.v1` | API para agente | `sessionId` e um candidato ICE tardio (`candidate`, `sdpMid`, `sdpMLineIndex`). Reservado: o app espera a coleta terminar antes de oferecer. |
| `pc.rtc.close.v1` | API para agente | `sessionId` e `reason` opcional (`requested`, `replaced`, `revoked`, `rescoped`): fechar o canal da sessão e soltar o que o PC segurava. `rescoped`: a pessoa perdeu um dos escopos do canal (o do PC ou o da TV) sem perder o acesso todo, e o app abre outro já com o que ainda vale (só vai a quem declara `tv.rtc.v1`). `replaced`: uma oferta de outro aparelho tomou o lugar (o app que perdeu o canal não tenta de novo sozinho). `revoked`: a sessão, a senha, a conta ou a permissão da pessoa deixou de valer. Sem resposta. |
| `pc.rtc.extend.v1` | API para agente | `sessionId` (a sessão de tela aberta), `parentSessionId` (o canal de controle dela) e `maxLifetimeSeconds` (30 a 90, contados do envio), com `deviceId`: a tela segue por mais um período sem oferta nova. A API só a manda depois de conferir de novo, com as regras da oferta, a permissão, a sessão de login, o aparelho e o canal de controle. Resposta em `command.result.v1`: sem erro, o prazo foi trocado; `rtc_closed`, a tela aberta não é essa, o dono a parou ou a confirmação chegou tarde (a tela aberta não muda); `device_denied` ou `device_pending`, o aparelho não está mais aprovado e a tela termina. Não há capacidade própria: um agente anterior responde `invalid_message` na hora, sem mexer na tela, e o app a renova por uma oferta. |
| `pc.rtc.closed.v1` | agente para API | `sessionId` e `reason` (`requested`, `connect_timeout`, `idle`, `failed`, `replaced`, `shutdown`, `disconnected`, `lifetime`: passou do teto de vida; `revoked`; `cloud`: chegou comando de entrada pela nuvem, e o canal fecha primeiro; `rescoped`): o canal da sessão fechou (a API grava a trilha), com `tvKeys` e `tvTexts` opcionais (só de um canal com o escopo `tv`): quantas teclas e textos da TV ele levou e a TV CONFIRMOU (o recusado, como o descartado pela revogação, não entra), que a API grava na trilha da TV no lugar de uma linha por tecla. Sem resposta. |
| `pc.rtc.reconcile.v1` | agente para API | Logo depois do `hello`, o canal direto que ficou aberto na queda da conexão (a API pode ter reiniciado e perdido o registro dele, e sem ele uma revogação não o acharia). `sessions` (um só, o agente tem um canal): `sessionId` e `ticket`, o bilhete que a API assinou na oferta. Nada mais é declarado pelo agente. A API só reinscreve a sessão se o bilhete é dela (HMAC), não venceu, é deste mesmo agente (o da conexão) e da mesma `sessionId`, e se a sessão de login que abriu o canal ainda existe e não foi revogada; depois reconfere as permissões pelas regras da oferta. O que continua valendo recebe `pc.rtc.reconciled.v1`; sem direito, com um escopo a menos ou com bilhete inválido recebe `pc.rtc.close.v1` (`revoked` ou `rescoped`). Só vai de um canal cuja oferta trouxe `ticket`, e a API só aceita de uma conexão que declarou `pc.rtc.reconcile.v1` (o agente só a declara depois de a API a listar em `features`). Sem resposta em 10 segundos o agente fecha o canal. |
| `pc.rtc.reconciled.v1` | API para agente | `sessionIds` (um): os canais que a API reconheceu e conferiu de novo; seguem abertos. Resposta a `pc.rtc.reconcile.v1`; sem resposta do agente. |
| `pc.unlock.request.v1` | API para agente | `requestId` (UUID). Sai depois de o dono daquele PC (quem o pareou) confirmar com a passkey, só a um agente conectado que declarou a capacidade `pc.unlock.v1`, e só à sessão conferida. Há um pedido por vez para cada agente. O agente responde `pc.unlock.codes.v1` e depois `command.result.v1`; a API espera o resultado por 10 s. Desligado por padrão (ver abaixo). |
| `pc.unlock.codes.v1` | agente para API | `requestId` (o do pedido), `session` (sessão do Windows do ajudante, 0 a 4294967295), `keyIds` (1 a 4, sem repetição, 16 hexadecimais minúsculos cada: as chaves fixadas no PC) e `codes` (1 a 4, sem repetição, 64 hexadecimais minúsculos cada, um por conexão). Sai em resposta a `pc.unlock.request.v1`, antes do `command.result.v1`; `correlationId` é o do comando. A API não os registra. Desligado por padrão. |
| `pc.unlock.proofs.v1` | API para agente | `requestId` e `proofs` (1 a 4, sem repetição, 198 hexadecimais minúsculos cada: 99 bytes), uma para cada código, na mesma ordem. Sai depois de a API receber os códigos, ter uma chave que o PC aceita e gravar a aprovação na auditoria; só à mesma sessão do pedido. O agente responde `pc.unlock.result.v1` e depois `command.result.v1`. Desligado por padrão. |
| `pc.unlock.result.v1` | agente para API | `requestId` e `accepted` (1 a 4 booleanos, na ordem das provas; verdadeiro é a prova que abriu a conexão dela). Sai em resposta a `pc.unlock.proofs.v1`, antes do `command.result.v1`; `correlationId` é o do comando. Desligado por padrão. |

As quatro mensagens `pc.unlock.*` (ADR 0041) pedem só a capacidade `pc.unlock.v1` e vêm **desligadas por padrão**: a rota `POST /api/v1/devices/agents/{id}/unlock-approval` só existe com `Modules:Devices:UnlockApproval:Enabled` ligado e uma chave de assinatura válida. Cada prova vale por `ProofSeconds` (de 1 a 120, padrão 120).

Com a aprovação ligada existem também duas rotas com os valores que o PC precisa fixar (ADR 0042). `GET /api/v1/devices/agents/{id}/unlock-trust` responde `device`, `keys` (as chaves públicas atual e anterior, em base64) e `code` à conta que pareou o PC; para qualquer outra, administrador incluído, o PC não existe (404). `GET /api/v1/devices/agents/{agentId}/unlock-candidates` responde `device` e `keys`, sem o código, só ao token daquele agente. O código tem 16 caracteres e é calculado como descrito em `agent/secure-desktop/vectors/unlock-trust.v1.json`; quem o calcula de valores recebidos confere antes que `device` é um identificador de agente (`a-z`, `0-9` e hífen) e que cada chave é base64 canônico de 32 bytes. A API não sabe se a conta tem passkey: é o app que só mostra o código a quem tem.

O canal direto (`pc.rtc.v1`) é um acelerador opcional: o app e o PC trocam o mesmo conjunto de comandos por um canal de dados WebRTC, sem passar pela API. Os pedidos de clique, tecla, texto e mídia pela nuvem levam um `seq` opcional, de um contador só e crescente, e uma `epoch` (16 hexadecimais sorteados quando a página abre) que diz de qual página ele vem: o app declara no canal direto a época e o último número que emitiu (`ce` e `cs`), e o agente trata como anterior à troca de caminho o pedido da nuvem com a mesma época e `seq` até esse número (época diferente ou ausente fecha o canal) (ele executa, mas não fecha o canal). O movimento da nuvem (que tem numeração própria) nunca fecha o canal. A API só repassa o `seq` a quem declara `pc.rtc.v1`. A capacidade só é declarada depois de a API listar `pc.rtc.v1` em `features`, e o agente só a declara se a biblioteca está instalada e a configuração `pc_direct` está ligada. Sem o canal, tudo segue pela nuvem.

Falhas voltam em `command.result.v1` com `error.code` estável: `unsupported` (sistema sem suporte), `unknown_app` (favorito
que não existe mais) e `failed` (o Windows recusou).

### Arquivos do PC (`pc.files.v1`)

A troca de arquivos tem dois caminhos. O **controle** (listar, mudar, começar e cancelar) usa as mensagens abaixo pela nuvem; os **bytes** vão pelo canal WebRTC `files`, direto entre o app e o PC, e nunca passam pela API. As mensagens, menos as de `pc.files.access.*`, só vão ao agente que declarou `pc.files.v1`, o que ele só faz com os arquivos ligados no PC e depois de a API listar a capacidade em `features`.

Um endereço é sempre `{ root, path }`: o identificador de uma raiz que o agente publicou e a lista de nomes abaixo dela. O caminho do sistema nunca viaja, em nenhum sentido. Cada nome segue `fileName` do `envelope.schema.json`; o agente confere de novo e soma o que o esquema não expressa (forma NFC, 255 unidades UTF-16 por nome e 240 no caminho inteiro).

| `type` | Direção | Corpo |
|---|---|---|
| `pc.files.roots.query.v1` | API para agente | Sem corpo: pede as raízes. O agente manda `pc.files.roots.v1` e só depois responde `command.result.v1`; o mesmo vale para os outros pedidos que têm resposta própria. |
| `pc.files.roots.v1` | agente para API | `roots` (até 24 de `{ id, label }`) e `at`. `inbox` é a pasta dos arquivos recebidos; as outras só vêm com o gerenciador ligado no PC. |
| `pc.files.list.query.v1` | API para agente | `folder`, `order` opcional (`name`, padrão, com as pastas primeiro, ou `recent`) e `cursor` opcional (o da página anterior). |
| `pc.files.list.v1` | agente para API | `folder`, `items` (até 100 de `{ name, kind, size, modifiedAt, onPc }`), `cursor` quando há mais, e `at`. O agente fecha a página antes dos 100 quando os nomes fariam a mensagem passar de 64 KB. `size` é 0 em pasta; `onPc` falso é um item que só está na nuvem. |
| `pc.files.change.v1` | API para agente | `changeId` (do app), `kind` e `folder` (onde a mudança acontece), mais: `folder` cria `newName`; `rename` troca o nome do único item de `names` por `newName`; `move` e `copy` levam `names` (1 a 100, sem repetir) para `to`, com `conflict` opcional; `recycle` manda `names` para a Lixeira. Não há exclusão definitiva. Responde `command.result.v1`. |
| `pc.files.put.begin.v1` | API para agente | `transferId` (do app; repetido, retoma), `folder`, `name`, `size` e `conflict` opcional: enviar um arquivo ao PC. |
| `pc.files.put.ready.v1` | agente para API | `transferId`, `offset` (o que já está guardado e conferido) e `at`. `offset` igual ao tamanho: não falta nada, o arquivo já tem o nome final. `missingBytes` só quando não cabe no disco, junto do erro `no_space`. |
| `pc.files.get.begin.v1` | API para agente | `transferId`, `folder`, `name` e `offset` (o que o app já tem conferido): trazer um arquivo do PC. |
| `pc.files.get.ready.v1` | agente para API | `transferId`, `size`, `offset` (de onde o agente vai mandar; 0 quando o arquivo mudou, e o app descarta o que tinha) e `at`. `offset` igual ao tamanho: não falta nada. |
| `pc.files.cancel.v1` | API para agente | `targetId`: o `transferId` ou o `changeId` do que está em andamento. |
| `pc.files.access.query.v1` | API para agente | Sem corpo: pergunta se os arquivos estão ativos. Só ao agente que declarou `pc.files.access.v1`, com os arquivos ligados ou não. |
| `pc.files.access.off.v1` | API para agente | Sem corpo: desliga os arquivos neste PC, na hora. Nenhuma mensagem os liga de novo: isso só se faz no PC. |
| `pc.files.access.v1` | agente para API | `state` (`on` ou `off`), `since` opcional (desde quando valem para todos os aparelhos da conta que pareou o PC; ausente com `on`, cada aparelho novo ainda é perguntado no PC) e `at`. |

**Confirmação de que o celular guardou o arquivo.** Depois de salvar um arquivo de `inbox`, o app repete `pc.files.get.begin.v1` com o mesmo `transferId` e `offset` igual ao tamanho. O agente responde o mesmo `offset`, não abre o canal e não ocupa a vez de outra troca. Se ele mesmo pôs ali aquela cópia para o celular, o prazo para apagá-la começa (`pc_files_sent_hours`, 24 horas por padrão); nenhum outro arquivo é apagado. O último `ACK` do canal não vale como confirmação: os bytes chegaram, mas o celular ainda pode não os ter salvo. Por isso o app não repete o pedido com o arquivo já inteiro antes de salvá-lo. Se a resposta vier com outro `offset` (o agente reiniciou ou o arquivo mudou), o app manda `pc.files.cancel.v1`, e a cópia fica.

`conflict` decide o nome repetido: `rename` (padrão, vira `nome (2).ext`), `replace` (só depois de a pessoa responder) ou `refuse` (nada muda e o erro é `exists`). Os códigos de recusa são os de `RefusalReason` do agente (`core/pc/files/paths.py`), mais `exists` e os gerais (`unsupported`, `failed`). Nomes, caminhos e conteúdo nunca vão para registro nem trilha de auditoria.

## TV Livre

Módulo opcional da Android TV e do Google TV (o launcher de `apps/tv-launcher`). O agente anuncia a capacidade
`tv.livre.v1`; sem ela (TV Samsung, ou agente antigo) a API não oferece o módulo e não manda nada destas mensagens.
Cada passo é um comando isolado, reversível e pedido pelo dono; nada roda sozinho.

`tv.livre.v2` é a capacidade dos acréscimos do módulo: o tempo no pedido de dormir, o nível do launcher e o `apply` que
não interrompe o que está na tela. O agente só a declara depois de a API a listar em `features` (o esquema de cada
mensagem é fechado, e uma API anterior recusaria o campo), e a API só manda e lê os campos novos de quem a declara; para
os demais ela tira `builtin.network`, `builtin.inputs` e `builtin.brand` da configuração. O launcher é tolerante: um app
antigo ignora o que não conhece, e o agente descobre o nível dele com `am broadcast ... .action.QUERY` (resposta
`level=N`; sem resposta, nível 1).

`tv.livre.notice.v1` é a capacidade do aviso ao dono num resultado que deu certo (`body.notice` do
`command.result.v1`). É separada de `tv.livre.v2` porque a API que já anuncia `tv.livre.v2` tem o resultado fechado sem
`notice` e recusaria o frame: o agente só a declara, e só manda o aviso, depois de a API a listar em `features`.

`tv.livre.sleep-no-install.v1` (mesmo rollout: só depois de a API a listar) diz que o agente honra `skipInstall` no
`sleep`: confere o launcher na hora e, ausente, recusa com `launcher_required` em vez de instalá-lo. A API manda o campo
no dormir de quem não é o dono, e só a agente que a declara; para os demais mantém só a leitura (`status`) antes.

| `type` | Direção | Corpo |
|---|---|---|
| `tv.livre.v1` | API para agente | `requestId` (UUID gerado pela API) e `action`: `status` (só lê), `install` (captura e ensaia o launcher de fábrica, baixa o APK, confere o hash e a assinatura contra o certificado fixado no agente e instala, conferindo que o app abriu; não o define como padrão), `set-home` (define como padrão e verifica; `disableFactory` opcional desativa o de fábrica depois da verificação), `restore` (Voltar ao Original: reabilita, define o original, verifica e só então desinstala; `uninstall` padrão sim), `apply` (grava a configuração: `configJson`, `revision` e `photoId` opcional), `set-apps` (`disable` e `enable`, `pm disable-user`, reversível, com lista de proteção) e `sleep` (Modo Dormir; `minutes`, de 0 a 720, é o tempo até a TV acordar sozinha, e só vai a agente que declara `tv.livre.v2`; `skipInstall` recusa em vez de instalar o launcher ausente, e só vai a agente que declara `tv.livre.sleep-no-install.v1`). |
| `tv.livre.photo.v1` | API para agente | Um pedaço da foto do fundo: `photoId`, `index` e `total` (até 16), `sha256` da foto inteira e `data` (base64, até 30 KB de bytes). O transporte recusa mensagem acima de 64 KB, por isso a foto vai em pedaços; o agente junta, confere tamanho, JPEG e hash e guarda até o `apply` que cita o `photoId`. |
| `tv.livre.state.v1` | agente para API | O estado depois de cada ação, **antes** do `command.result.v1` do mesmo comando (como o relatório da limpeza): `requestId` (o do pedido), `supported` (Android 9 ou mais com leanback), `installed`, `version`, `isHome`, `factoryLauncher`, `disabledPackages` e `apps` (`package`, `factory`, `disabled`). Com `tv.livre.v2`: `launcherLevel` (o nível do launcher lido na TV, que só cresce quando o app ganha algo que o site usa; um launcher sem a pergunta é o nível 1) e `applyDeferred` (o `apply` só gravou o arquivo porque outro app estava na frente da TV). Com `tv.livre.state.published_version` em `features` (entrada só da lista, sem capacidade no `hello`): `publishedVersion` (`x.y.z`, a versão do launcher publicado agora, com o app instalado; some quando o agente não consegue lê-la), que a tela compara com `version` para oferecer a atualização. |

O agente guarda em disco, antes de cada passo que muda a TV, o launcher de fábrica e o que ele desativou, para o
Voltar ao Original sobreviver a uma queda. Falhas voltam em `command.result.v1` com `error.code` estável
(`unsupported`, `not_installed`, `invalid_config`, `verify_failed`, `protected_package`, `launcher_not_running`, `apk_hash_mismatch`, `apk_signer_mismatch`, `signer_not_pinned` e os
`adb_*`). Um pedido que deu certo pode levar um aviso ao dono em `body.notice` do `command.result.v1` (só com `ok: true`; texto de 1 a 500 caracteres; por exemplo, o pacote da TV TCL restaurado depois do TV Livre): só vai à API que lista `tv.livre.notice.v1` em `features`, do agente que a declara no `hello`, e o `ok: false` continua com `error.message` e sem `notice`. O corpo de `configJson` segue `tv-launcher/config.v1.schema.json` (sem `schema`, `revision` nem o nome da foto,
que o agente acrescenta depois de conferir tudo: campo desconhecido recusa o pedido inteiro).

## Manutenção remota

Só o administrador, e só por agente: ver o registro e pedir ao agente que se atualize ou reinicie. As capacidades
`agent.logs.v1` e `agent.maintenance.v1` (no `agent.hello.v1`) dizem se o agente sabe fazer; sem elas a API não manda
o pedido e a tela diz para atualizar o agente. O `hello` também pode trazer `os` (sistema do PC) e `tv` (`kind` e `host`
da TV que ele controla) e `update` (o estado da auto-atualização, abaixo), todos opcionais.

Na passagem de uma versão do agente para outra o processo novo conecta antes de o antigo sair e diz, no `hello`, `instanceId` (UUID desta execução) e `handover: true`; o agente só envia esses campos depois de ver `agent.handover.v1` entre as funções que a API lista em `/info` (uma API antiga recusaria o `hello`, que é fechado). `handover: true` exige `instanceId` (o esquema o impõe e a API confere os dois). A conexão da versão nova se apresenta como CANDIDATA numa rota própria (`GET /api/v1/devices/agents/{agentId}/ws/handover`, e não um cabeçalho: uma API que ainda não conhece a passagem ignoraria o cabeçalho, trataria a candidata como conexão comum e substituiria a antiga com `4409`, enquanto a rota que ela não tem responde 404 e ninguém sai): até o primeiro quadro ela fica fora do roteamento e não fecha a antiga, que segue a atual e recebe os comandos. Só com um `agent.hello.v1` válido de passagem (`handover: true` e `instanceId`; um hello comum ou com `handover` falso de quem se disse candidata a descarta, sem tocar na antiga) a candidata é promovida (troca atômica), recebe antes de tudo a confirmação `agent.handover.accepted.v1` (com o `instanceId` e o id do hello; é por ela que o agente deixa de ser candidato, e sem ela toda reconexão dele volta como candidata, na rota da candidata) e a antiga recebe `4410` `handover` (encerra sem reconectar), em vez de `4409` `replaced` (o agente que recebe `replaced` espera e reconecta). O `4410` só vai à antiga que declarou a capacidade `agent.handover.v1` no `hello` (o agente só a declara depois de a API a listar em `features`, como as demais); sem ela a antiga sai com `4409`, que toda versão entende. Antes do `4410` a API espera (até `DrainWaitSeconds`) os comandos que a antiga recebeu responderem, e as respostas que ela ainda mandar valem; depois da confirmação o `hello` do agente deixa de trazer `handover` e `instanceId`. Se a candidata cair, ficar muda por poucos segundos, mandar outra coisa ou um hello com `handover` sem `instanceId` válido, é descartada e a antiga não é fechada. Uma conexão comum (rota `.../ws`: reconexão, inclusive depois de um `4411`) substitui a anterior na hora, com `4409`.

| `type` | Direção | Corpo |
|---|---|---|
| `agent.logs.request.v1` | API para agente | `requestId` (UUID gerado pela API) e `lines` (1 a 1000). Nunca leva caminho: o agente lê só o próprio arquivo de registro. |
| `agent.logs.v1` | agente para API | `requestId` (o do pedido), `text` (até 49152 caracteres, já sem tokens, `Authorization`, códigos de pareamento e senhas), `lines`, `truncated` (o agente tirou linhas antigas para caber) e `at`. |
| `agent.maintenance.v1` | API para agente | `action`: `update` (o supervisor roda a auto-atualização agora; o agente só reinicia se houver versão nova) `restart` (o supervisor reinicia o agente) ou `rollback` (o supervisor volta para a versão anterior guardada em `app.previous`, bloqueia a que sai e reinicia; o agente recusa com `no_previous_version` se não houver). |
| `net.wake.v1` | API para agente | Acorda outro aparelho da mesma rede local (um PC desligado da casa) pelo pacote mágico (Wake-on-LAN). Só vai ao agente que declara a capacidade `net.wake.v1`, que ele só declara depois de a API listá-la em `features` e com a opção `net_wake` ligada (padrão). `mac` (seis pares hexadecimais separados por `:`). Nenhum endereço: o agente manda só para a difusão de cada rede local real dele (privada, ligada), portas 9 e 7. Recusa MAC de difusão, multicast ou zerado. Teto de envios por hora para todos os MACs juntos (`net_wake_per_hour`, padrão 6). Responde com `command.result.v1`: `ok` é "o pacote saiu" (não há como saber se o aparelho acordou); erros `invalid_mac`, `wake_rate_limited`, `no_local_network`, `wake_failed`. O registro do agente mostra só o último byte do MAC. |
| `agent.update.status.v1` | agente para API | O estado da auto-atualização, o mesmo objeto de `update` no `hello`: `outcome` (`not_checked`, `updating`, `updated`, `up_to_date`, `failed`, `blocked` ou `rolled_back`), `installedSha` e `installedAt` (a versão instalada), `latestSha` (o commit mais novo que a última checagem viu), `checkedAt`, `nextCheckAt`, `reason` (curto, já sem segredos, até 200 caracteres), `blockedSha` (versão que caiu repetidamente) e `rolledBack` (houve volta à versão anterior). Só `outcome` é obrigatório. O agente manda quando a checagem roda; agente antigo não manda nada e a tela diz "versão desconhecida". |

## Diagnóstico do agente

O agente guarda num arquivo local (limitado, sem duplicar) os erros e as ocorrências dele mesmo (queda do processo, tarefa de fundo que falhou, reparo feito, atualização recusada) e os envia depois do `hello`. A capacidade `agent.diagnostics.v1` diz que ele sabe. O texto já chega sem caminhos, endereços, nomes de usuário e segredos; a API guarda por pouco tempo e só o administrador vê, em Sistema.

| `type` | Direção | Corpo |
|---|---|---|
| `agent.diagnostics.v1` | agente para API | `events` (1 a 20, na ordem em que aconteceram): `id` (UUID, a API ignora repetidos), `at`, `kind` (`a-z`, `0-9`, `_` e `.`, até 48), `severity` (`info`, `warn`, `error`), `component` opcional (até 32), `detail` (1 a 300 caracteres, já sem dados pessoais) e `count` opcional (quantas vezes a mesma ocorrência se repetiu antes do envio). Sem resposta: o agente apaga o que enviou. O agente só declara a capacidade e envia depois de `GET /api/v1/devices/info` listar `agent.diagnostics.v1` em `features`. |

Como na limpeza da TV, `agent.logs.v1` sai **antes** do `command.result.v1` do mesmo comando. `agent.maintenance.v1` só é
respondido com `command.result.v1`, assim que o pedido foi entregue ao supervisor do Windows (o mesmo mecanismo do menu da
bandeja). O agente reinicia por conta do supervisor, nunca por um código de saída do próprio processo.

As teclas opcionais que a TV de fato tem são declaradas no `agent.hello.v1` como `tv.key.<TECLA>` (por exemplo `tv.key.INPUT`,
`tv.key.GUIDE`): é essa lista que o app usa para oferecer os botões extras, e uma TV sem a capacidade não os mostra.

O transporte recusa mensagens acima de 64 KB. Por isso o agente pode mandar a mesma lista de `tv.apps.v2` mais de uma vez, cada mensagem
levando só parte dos ícones.

Os resultados voltam em `command.result.v1` (com `correlationId` igual ao `id` do comando). Nenhum corpo traz segredo.

A limpeza da TV é o único comando cujo resultado carrega dados: o agente manda `tv.cleanup.result.v1` **antes** do
`command.result.v1` do mesmo comando (a API trata os quadros de um agente em ordem) e o `requestId` é o que liga os dois,
porque a API não conhece o `id` do envelope que ela mesma monta. Se o ADB não responde, só sai `command.result.v1`
com `ok: false`.
O formato do `type` aceita dois ou mais segmentos antes da versão (`tv.app.launch.v1`). Os esquemas só fixam o
formato; quem decide o que pode ser aberto (por exemplo, quais esquemas de link) é o agente.

## Serviço de presença

O serviço de presença é um serviço do Windows separado do agente, que conecta antes do logon. Ele usa
uma rota própria, `/api/v1/devices/agents/<agentId>/presence`, e não o canal do agente:

- **Credencial:** só o token de presença (`uo_prs_...`) abre a rota; o token de dispositivo não. O token de presença
  não abre o canal do agente (`/ws`).
- **Uma direção só:** a API nunca manda nada por esse canal. Qualquer outro `type` fecha a conexão por política.
- **Um dono:** uma conexão de presença por agente; a nova substitui a anterior, sem tocar na conexão do agente.
- **Envelope:** `source` é `agent:<agentId>`, o mesmo agente pareado do token.

| `type` | Direção | Corpo |
|---|---|---|
| `presence.state.v1` | serviço de presença para API | `uptimeSeconds` (segundos desde que o Windows ligou, de 0 a 10 anos; a API calcula "ligado desde" com o próprio relógio), `session` (`none`: ninguém entrou; `open`: sessão ativa e desbloqueada; `locked`: sessão bloqueada ou desconectada), `agent` (`running`, `stopped` ou `unknown`: o agente pareado está no ar numa sessão) e `serviceVersion`. Sai ao conectar, quando o estado muda e a cada intervalo, como batimento. Fica só em memória na API, só na lista de aparelhos do dono. |

## Acesso antes do primeiro logon

As mensagens `prelogon.*` (ADR 0046) ligam a API ao serviço da tela de entrada, que tem credencial e rota próprias:
`/api/v1/devices/agents/<agentId>/prelogon`. As duas pontas existem e vêm desligadas.

- **Rota:** elas não passam pelo canal do agente nem pelo de presença. `source` e `target` usam `agent:<agentId>`, o
  agente pareado a que o serviço pertence.
- **Uma conexão:** `sessionId` é o mesmo da oferta ao resultado. Sem prova aceita não há tela nem digitação.
- **Texto digitado:** nenhuma mensagem tem campo para ele, que só passa pelo canal direto. Os esquemas são fechados: um
  campo a mais recusa a mensagem inteira.

| `type` | Direção | Corpo |
|---|---|---|
| `prelogon.state.v1` | serviço para API | `state` (`ready`, `connected` ou `closed`), `reason` só com `closed` (`off`, `lock_invalid`, `signed_in`, `unknown` ou `unavailable`) e `serviceVersion`. Sai ao conectar, quando o estado muda e a cada intervalo. |
| `prelogon.offer.v1` | API para serviço | `sessionId`, `sdp` (até 16 KB), `token` de uso único, `tokenTtlSeconds` (5 a 120) e `maxLifetimeSeconds` (30 a 3600). Não há escopos: o canal só leva a tela de entrada e a digitação nela. |
| `prelogon.answer.v1` | serviço para API | `sessionId` e `sdp`, a resposta à oferta; `correlationId` é o `id` dela. |
| `prelogon.challenge.v1` | serviço para API | `sessionId`, `windowsSession` (0 a 4294967295), `keyIds` (1 a 4, as chaves fixadas no PC) e `code` (64 hexadecimais minúsculos, de uso único); `correlationId` é o `id` da oferta. |
| `prelogon.proof.v1` | API para serviço | `sessionId` e `proof` (198 hexadecimais minúsculos: 99 bytes). Sai só depois da confirmação com a passkey por quem pareou o PC. |
| `prelogon.result.v1` | serviço para API | `sessionId`, `accepted` e `reason` só na recusa (`not_ready`, `busy`, `proof` ou `failed`); `correlationId` é o `id` da prova, ou o da oferta recusada antes dela. |

A prova tem o mesmo formato da de desbloqueio, com outro domínio na assinatura: `uniover-prelogon-proof-v1`. Por isso uma
não serve no lugar da outra. A janela assinada vai de 1 a 120 segundos. Os bytes estão em
`agent/secure-desktop/vectors/prelogon-proof.v1.json`; `lockScreenProof` é a prova da tela de bloqueio para os mesmos
dados e a mesma chave, que precisa ser recusada aqui.

**O lado do celular** está em `agent/prelogon/vectors/phone.v1.json`, o mesmo arquivo nos testes da API, do PC e da
página: as duas respostas HTTP (a da conexão, com `sessionId`, `sdp` e `token`, e a do resultado da prova) e as mensagens
do canal direto.

- **Dois canais de dados**, `input` e `screen`, ordenados e confiáveis. A primeira mensagem de cada um apresenta o `token`
  da oferta: no `input` o campo é `tok`, no `screen` é `token`.
- **`ready`** responde ao `auth` do `input`, com o tempo que resta (`life`, em segundos) e os comandos aceitos (`caps`):
  `pc.text.v2`, `pc.text.v3`, `pc.key.v2` e `pc.tap.v1`. Qualquer outro recebe `unsupported`, e segurar tecla ou botão
  também.
- **Antes da prova aceita**, um comando recebe `unlock_required` e não é guardado para depois; nenhuma imagem sai.
- **`bye`** diz por que a conexão acabou. Com `signed_in`, alguém entrou no Windows.

## Robô aspirador

As mensagens `vacuum.*` ([ADR 0059](../adr/0059-aspirador-pelo-agente.md)) levam a chave de um robô do app ao PC, selada, e
deixam o PC ler e comandar o robô. A capacidade é `vacuum.v1`, que o agente só declara depois de a API listá-la em
`features`. A API já as envia a quem a declara; o agente a declara a partir da versão 0.78.0.

| `type` | Direção | Corpo |
|---|---|---|
| `vacuum.key.begin.v1` | API para agente | `transferId` (UUID criado pela API), `robotId` (o id do robô na API) e `name` (até 60, só para a janela do PC). O agente cria o par da entrega, mostra o código e manda a oferta. |
| `vacuum.key.offer.v1` | agente para API | `transferId` e `publicKey` (o ponto P-256 sem compressão, 65 bytes em base64). O código não vai: só a tela do PC o mostra. |
| `vacuum.key.put.v1` | API para agente | `transferId`, `robotId` e `sealed` (base64, até 2.048 caracteres). O agente abre, lê o robô uma vez e só então guarda; `ok` quer dizer guardada. Uma chave que já estava lá só é trocada depois dessa leitura. |
| `vacuum.keep.v1` | API para agente | `robotIds` (0 a 8, sem repetir): **todos** os robôs que este PC pode guardar. O agente apaga os outros e só depois responde `ok`; vazia, ele não guarda nenhum. Um id que ele não tem não é erro. |
| `vacuum.read.v1` | API para agente | `robotId`. |
| `vacuum.command.v1` | API para agente | `robotId`, `control` (o `id` de um dos `controls`) e `value`: uma palavra ou verdadeiro ou falso, ausente numa ação. |
| `vacuum.state.v1` | agente para API | `robotId` e `controls`, depois de ler ou comandar. |

A oferta e o estado saem **antes** do `command.result.v1` do mesmo pedido, com o `correlationId` igual ao `id` dele. Num erro
eles não saem. Os corpos são fechados e não têm campo para a chave, para o id do robô no fabricante nem para o endereço.

**`controls`** é o que o plugin do app entrega (`UniOverVacuum.shape`), um item por controle da tabela, na ordem dela: `id`,
`kind` (`switch`, `choice`, `info` ou `action`), `place` (`main`, `comfort` ou `info`), `label`, `value`, `options` e `unit`.

- `value` está sempre presente, menos em `action`, que nunca o tem. `null` quer dizer que o robô não disse, ou disse algo que
  a tabela não tem. É verdadeiro ou falso em `switch`, uma palavra de `options` em `choice`, e palavra ou inteiro em `info`.
- `options` (`id` e `label`) fica ausente, nunca vazia, quando o valor não é uma palavra. `unit` fica ausente, nunca `null`,
  quando não há unidade.

**`error.code`** do `command.result.v1`, que continua texto livre. `message` é uma frase fixa por código, nunca o texto de uma
exceção. Valem também os códigos gerais do agente, como `agent_stopping`. O app recebe o mesmo código quando o robô não recebeu o comando; num comando, `uncertain`, `agent_stopping` e um código de fora da tabela viram o resultado `uncertain`, e nos outros pedidos o de fora chega como `failed`.

| `error.code` | Em qual pedido | Quando | O robô recebeu o comando? |
|---|---|---|---|
| `busy` | `key.begin`, `key.put`, `read`, `command` | Já há uma entrega aberta neste PC, ou outro pedido em curso para o mesmo robô | Não |
| `expired` | `key.put` | A entrega não está aberta: passou de 5 minutos, já foi usada, foi cancelada no PC ou nunca existiu | Não |
| `no_screen` | `key.begin` | Não há tela onde mostrar o código (sem sessão, ou sessão bloqueada) | Não |
| `sealed_invalid` | `key.put` | O texto selado não abre, é de outra entrega, PC ou robô, ou o conteúdo não tem os cinco campos | Não |
| `unreachable` | `key.put`, `read`, `command` | O robô não respondeu antes de qualquer envio | Não |
| `not_paired` | `key.put`, `read`, `command` | O robô recusou a chave | Não |
| `not_known` | `key.put`, `read`, `command` | O produto não está na tabela, ou a versão não é a que o agente fala | Não |
| `unknown_robot` | `read`, `command` | Este PC não guarda a chave deste robô | Não |
| `invalid` | `key.begin`, `command` | `control` ou `value` fora da tabela; ou um nono robô, com oito já guardados | Não |
| `failed` | todos | Qualquer outra falha, inclusive a do cofre do PC | Não |
| `uncertain` | `command` | O comando saiu e o robô não confirmou | Talvez |
| `agent_starting` | todos | Geral: o agente ainda está assumindo o PC e recusa antes de tratar a mensagem | Não |
| `invalid_message` | todos | Geral: a mensagem foi recusada antes de ser tratada | Não |

### A chave selada

O texto são cinco valores em UTF-8, separados por `\n` e sem `\n` no fim: `uniover-vacuum-key-v1`, o id do agente (sem o
prefixo `agent:`), `robotId`, `transferId` e `publicKey` como veio na oferta. Os dois ids são UUIDs em minúsculas, com hifens.

- **Código:** os primeiros 80 bits do SHA-256 do texto, do bit mais significativo ao menos, em 16 caracteres do base32 de
  Crockford (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`), em quatro grupos de quatro com hifens. O PC o mostra; o app calcula o seu e só
  sela se for igual ao que a pessoa digitou.
- **Chave do AES:** ECDH em P-256 entre o par descartável do app e o par da entrega; o segredo é a coordenada x, com 32 bytes.
  Depois, HKDF-SHA256 (RFC 5869) com **sal vazio** (o mesmo que 32 bytes zero), `info` igual ao texto e **saída de 32 bytes**.
- **AES-256-GCM:** nonce aleatório de 12 bytes, o texto como dados associados e etiqueta de 16 bytes, no fim do texto cifrado.
- **`sealed`:** chave pública descartável (65 bytes, sem compressão), nonce, texto cifrado e etiqueta, nesta ordem, em base64
  padrão com preenchimento.
- **Conteúdo:** um objeto JSON em UTF-8 com `key`, `device` (o id no fabricante), `product`, `version` e `address`, todos texto.
  A ordem dos campos não importa. Cabem 1.443 bytes.

`vacuum/seal.v1.json` tem os vetores: os dois pares de chaves, o nonce, os cinco valores, o conteúdo, `sealed` e o código. As
chaves são só para teste e não abrem nada. O `npm run validate` refaz cada vetor a partir dos próprios valores.

### A tabela dos produtos

`vacuum/products.json` diz o que cada produto faz com cada ponto de dados; `notice` é o aviso da licença de onde os números
vieram e acompanha qualquer cópia. `TuyaProfileTest` confere que a tabela do app é esta. Um produto fora dela não recebe nada.
Em cada item de `controls`, além de `id`, `kind`, `place`, `label` e `unit`:

- `point`: o ponto que se lê; ausente em `action`. Os valores do robô (`raw` e os de `points`) têm tipo: `"1"`, `1` e `true`
  são diferentes, e um valor de outro tipo é lido como `null`.
- `words`: o valor inteiro do robô (`raw`) e a palavra dele (`id` e `label`). Duas linhas podem ter a mesma palavra.
- `flags`: o valor é um inteiro de bits. `raw` 0 vale quando nenhum bit está ligado; nos outros, a primeira linha com o bit
  ligado ganha. A linha sem `raw` vale para o que sobrar.
- Sem `words` nem `flags`, um `info` é um inteiro a partir de 0.
- `sends`: os pontos que cada `value` envia, todos numa mensagem só; numa ação, sem `value`. Quem não tem `sends` só é lido.
- Um `switch` é verdadeiro quando `point` é verdadeiro ou falso e todo ponto do envio de `true` está como ele o deixaria; um
  ponto que o robô não diz não conta.

`options` de `vacuum.state.v1` são as palavras de `words` ou `flags`, na ordem e sem repetir.

## Como validar

```
npm ci
npm run validate
```

## Configuração do launcher da TV

`tv-launcher/config.v1.schema.json` descreve o `config.json` que o agente grava na TV e que o APK de
`apps/tv-launcher` lê (relógio, papel de parede, apps visíveis e ordem, ícones, Modo Dormir). Não é uma mensagem
do envelope: vive à parte, sem tipos gerados, e o `npm run validate` confere os exemplos de
`tv-launcher/examples/valid` (todos passam) e `examples/invalid` (todos falham). O launcher lê os mesmos exemplos nos
seus testes.

- Versão no próprio arquivo (`"schema": 1`). Mudança incompatível cria `config.v2.schema.json`; o launcher ignora um
  arquivo de versão que não conhece e segue com o que já tinha.
- O esquema é estrito para quem escreve (campo desconhecido é erro). O launcher é tolerante ao ler: ignora campo
  desconhecido e volta ao padrão num valor inválido, para uma home nunca cair por causa de um arquivo mal escrito.
- `revision` cresce a cada escrita; com duas vias de entrega (arquivo e broadcast), vale a maior.

## Limpeza do PC

`pc-cleanup/scan.v1.schema.json` descreve o relatório que o agente monta ao medir o que uma limpeza do PC liberaria: um tamanho por
categoria (`temp`, `recycleBin`, `browserCache`, `systemCache`). Não é uma mensagem do envelope: nenhuma parte o envia nem declara
capacidade, e ele não tem tipos gerados. O `npm run validate` confere os exemplos de `pc-cleanup/examples`.

- A verificação só lê: nada é apagado, movido nem gravado. O relatório leva só tamanhos e contagens, nunca um nome ou um caminho.
- As pastas são uma lista fechada, abaixo dos dados locais do usuário do Windows. Documentos, downloads, histórico e senhas do navegador
  ficam de fora, e nenhum atalho é seguido.
- Um arquivo temporário com menos de 7 dias conta em `keptBytes`, fora de `bytes`. `complete: false` diz que o prazo acabou antes.
- A lixeira guarda o que a pessoa apagou: quem mostrar o relatório não deve deixá-la marcada de início.

## Geração

`contracts/` é a fonte de verdade: tudo que as três linguagens usam sai daqui, nunca é editado à mão e leva no
topo o cabeçalho "GERADO por `npm --prefix contracts run generate` — não editar".

```
npm --prefix contracts ci
npm --prefix contracts run generate   # valida, gera e grava os arquivos
npm --prefix contracts run check      # gera numa pasta temporária e falha se algo versionado divergir
```

O que o `generate` produz, nesta ordem:

| Alvo | Saída | Ferramenta (versão fixa) |
|---|---|---|
| OpenAPI | `contracts/http/openapi.json` | teste de integração `OpenApiContractTests` (sobe o Host em Development, sem banco; chaves ordenadas, sem servidores, `info.version` fixa) |
| C# | `apps/api/src/UniOver.BuildingBlocks.AgentProtocol/Generated/` | `quicktype` 26.0.0 (SystemTextJson), um arquivo por `type`, mais `AgentMessageTypes` |
| Python | `apps/agent/src/uniover_agent/contracts/` (modelos pydantic, `registry.py`, cópia dos esquemas em `schemas/`) | `datamodel-code-generator` 0.86.0 via `uvx` |
| TypeScript (HTTP) | `apps/web/src/app/core/api/generated/schema.ts` | `openapi-typescript` 7.13.0 |
| TypeScript (mensagens) | `apps/web/src/app/core/api/generated/agent/*.ts` | `json-schema-to-typescript` 16.0.0 |

Regras de uso:

- Mudou um esquema em `agent/` ou um endpoint da API? Rode o `generate` e inclua os arquivos gerados no mesmo commit.
  O `check` roda na esteira (`contracts-sync`) e reprova qualquer diferença, inclusive arquivo que sobrou sem fonte.
- Os esquemas ficam embutidos no assembly `UniOver.BuildingBlocks.AgentProtocol`; o `AgentEnvelopeValidator`
  (JsonSchema.Net) valida por eles. Os modelos pydantic não reproduzem `if/then/else` do JSON Schema: a validação
  completa no agente é a do `jsonschema` sobre `contracts/schemas/`.
- Precisa do .NET (versão do `apps/api/global.json`), Node 24 e `uv`.

### TV pelo canal direto (`tv.rtc.v1`)

O canal direto também leva as **teclas e o texto da TV** que o agente controla, quando a oferta traz o escopo `tv`. O app manda os mesmos `tv.key.v2`, `tv.key.v3` e `tv.text.v1` da nuvem (`{ k: "cmd", t, b }`), o agente os valida pelo mesmo portão de esquema e os entrega ao MESMO caminho das teclas da nuvem (sessão da TV, descarte por idade, junção de repetições): nada de caminho paralelo. A tecla `POWER`, o desligamento, abrir app, limpar e as demais ações da TV continuam só pela nuvem, onde a API confere a permissão de cada uma e grava a trilha. A API só concede o escopo `tv` a quem pode controlar aquela TV (`tv:control` e a TV entre as dela) no instante da oferta, só a agente que declara `tv.rtc.v1`, e fecha o canal (`revoked`) ou o reabre com o que sobrou (`rescoped`) quando a permissão ou a filiação à TV mudam. Um canal com o escopo `tv` e sem o `pc` nunca recebe o ponteiro nem comando `pc.*`, e não pede a aprovação do aparelho no PC. O agente só declara `tv.rtc.v1` depois de a API listá-la em `features`, e só se o canal direto do PC existe neste agente. Sem o canal, a TV segue pela nuvem.

### Reconciliar o canal depois de a API reiniciar (`pc.rtc.reconcile.v1`)

O registro das sessões do canal direto fica em memória na API. Se ela reinicia com um canal aberto, o agente o segue segurando (até 30 s sem API, e depois que ela volta, até a vida máxima), mas uma revogação não o acharia. Por isso a API **assina**, na oferta, um bilhete (`ticket`: HMAC-SHA256 sobre a sessão, quem abriu, a sessão de login, o aparelho, os escopos, a TV, o agente, a emissão e o fim da vida máxima do canal), com uma chave derivada (HKDF, contexto próprio) da chave de assinatura do JWT que ela já tem: nenhum segredo novo. O agente só o guarda. Ao reconectar, o agente que declara `pc.rtc.reconcile.v1` manda `pc.rtc.reconcile.v1` com `sessionId` e `ticket`, e **nada do que ele declare é confiado**. A API só reconstrói a sessão (com o mesmo id) se o bilhete tem a assinatura dela e não venceu, é do mesmo `agentSlug` da conexão autenticada e da mesma `sessionId`, e se a sessão de login do bilhete ainda existe e não foi revogada (sair, "sair de todos", senha trocada, reutilização do token); depois reconfere pelas regras da oferta (`module:pc` e o computador da própria pessoa para o `pc`; a TV que o módulo TV diz que ela controla, e que é deste agente, para o `tv`; e o aparelho não recusado no PC) e, imediatamente antes de confirmar, que a sessão continua no registro e sem revogação pendente. As lápides em memória (sessões que a API já fechou) e a regra de que outra sessão viva no PC vence são só reforço. Tudo de pé: `pc.rtc.reconciled.v1`. Perdeu um escopo: `pc.rtc.close.v1` com `rescoped` (o app abre outro com o que sobrou). Perdeu tudo, ou bilhete inválido: `revoked`. O agente fecha o canal se a confirmação não vem em 10 s (`pc_direct_reconcile_seconds`), e um canal aberto sem bilhete (de antes da capacidade, ou de uma sessão sem sessão de login) não pode ser reconhecido e é reaberto pelo app (`rescoped`). Os dois lados são protegidos por capacidade: o agente só a declara depois de a API a listar em `features`, a oferta só leva o `ticket` a quem a declara, e a API ignora (e registra) um reconcile de uma conexão que não a declarou.

### Protocolo do canal da tela do PC (WebRTC `screen` e cabeçalho binário `UOSF`)

A exibição remota da tela do PC opera via canal direto WebRTC exclusivo com label `"screen"`, configurado como ordenado e confiável (`ordered: true`, sem limite de tempo de vida de pacote ou de retransmissões). O canal transporta mensagens de controle e medição em JSON e os quadros comprimidos em formato binário.

#### Mensagens do canal
Cada mensagem de controle ou medição é um texto com o objeto JSON nu, identificado pelo campo `k`: não há envelope (`v`, `id`, `type`, `body` etc.), a API não participa do canal e esses objetos não entram nas constantes dos `type` nem no registro de mensagens do agente. O nome entre parênteses abaixo é o do esquema em `agent/screen/messages/` (a `auth` não tem esquema). Os esquemas são fechados (campo desconhecido é inválido) e campo opcional pode faltar, mas não vir `null` (só `layout` e `cpu` admitem `null`). Os tipos gerados nas três linguagens servem de modelo; quem define os limites é o JSON Schema.

- A primeira mensagem do cliente deve ser `{"k": "auth", "token": "..."}`, apresentando o bilhete de uso único emitido na oferta; conexões fora da rede local (LAN) ou com token inválido/expirado são encerradas imediatamente.
- `s.get` (`pc.screen.get.v1`): o cliente pede um quadro por vez; o próximo só sai após a resposta (quadro JPEG ou `s.same`). Limites: `width` (128 a 1920 pixels físicos, padrão 1280), `fps` (1 a 10 quadros/s, padrão 5), `marker` (0 a 65535, padrão 0), `monitor` (0 a 2147483647; omitido é o monitor principal), `reset` (booleano, padrão false, força envio sem CRC e zera contadores) e `base` (0 a 65535, opcional): a sequência da imagem que o app mostra agora, só para o PC que declarou `pc.screen.blocks.v1`; a resposta pode então ser um quadro da versão 2 do [cabeçalho binário](#cabeçalho-binário-uosf).
- `s.mon` (`pc.screen.mon.v1`): lista de 1 a 16 monitores anunciada antes do primeiro quadro e relida a cada 30 quadros ou quando um monitor pedido não é encontrado. Cada monitor declara `id` (0 a 2147483647), `primary` (booleano), `width` e `height` (1 a 100.000), `x` e `y` (-100.000 a 100.000, coordenadas físicas da origem no desktop virtual; `left` e `top` aceitos como fallback). `layout` é o CRC-32 do arranjo inteiro (0 a 4294967295); o esquema admite `null`, e um PC anterior ao toque omite o campo.
- `s.same` (`pc.screen.same.v1`): resposta a `s.get` quando o CRC-32 do recorte atual (com semente de dimensões) coincide com o anterior e `marker == 0` e `reset == false`. Traz `crc` (0 a 4294967295).
- `s.cur` (`pc.screen.cur.v1`): posição física do cursor (`x`, `y` entre -100.000 e 100.000). Enviado a cada 1/30 s apenas quando o cursor se move e o buffer do canal tem até 64 KiB (`4 * CHUNK_BYTES`), descartando posições intermediárias quando a rede está ocupada com quadros.
- `s.state` (`pc.screen.state.v1`): estado do desktop (`ok`, `locked`, `elevated`, `stopped`), verificado a cada 0,25 s. Na transição para `locked` ou `stopped` (quando o dono encerra o compartilhamento na bandeja do PC), o aviso é enviado, o buffer do canal é drenado por até 1 segundo e o canal é fechado. Depois de `stopped` nenhum quadro sai. A parada vale também para a renovação da mesma visualização (a sessão seguinte do mesmo canal de controle e aparelho, aberta até 15 s depois do fim da anterior): essa sessão envia só `stopped`, antes de qualquer `s.mon`, e fecha. O app mostra a parada como estado próprio e não renova. Como o PC não sabe se o app ouviu o aviso (o app descarta o que chega de uma sessão que ele já trocou), o prazo de 15 s passa a contar da primeira sessão que entregou `stopped` e não se estende mais: um pedido da pessoa dentro dele ainda recebe só `stopped`, e o pedido feito depois abre outra visualização.
- `s.stat` (`pc.screen.stat.v1`): métricas de custo (`bytes`, `cpu` em % ou `null`, `privateMB` da memória privada do processo), enviado a cada quadro quando `marker != 0`.

#### Prazo da sessão da tela

Uma sessão da tela vale 90 s a partir da última vez que a API conferiu a permissão. O app pede mais tempo na metade do prazo (`POST /api/v1/pc/rtc/{sessionId}/extend`, com o `parentSessionId`), a API faz de novo as conferências da oferta e manda `pc.rtc.extend.v1` ao agente: a conexão, o processo da tela, a imagem e o que o dedo segura seguem os mesmos. Sem servidor ou sem PC no ar, o app repete o pedido a cada 5 s dentro do tempo que resta; uma queda de até 30 s cabe nele, e durante ela a tela aberta segue com o canal de controle. Sem confirmação nova, a tela termina no fim do prazo. A retirada da permissão, o fim da sessão de login ou do canal de controle, a recusa do aparelho e o "Parar" no PC a encerram na hora, também durante um pedido.

Quem conta o prazo é o agente, que encerra o processo da tela; o processo recebe em `maxLifetimeSeconds` só o que resta do canal de controle (até 900 s). Depois de a API reiniciar, a tela ligada a um canal reconciliado volta ao registro no pedido seguinte, com o id que o agente confirma; até lá, a perda de `pc:screen` reabre esse canal (`rescoped`), o que encerra a tela, e o agente não a guarda para o canal seguinte se esse cair. Se o canal de controle cai enquanto o agente responde ao pedido, a API responde 410 e a tela segue aberta: o app pede de novo pelo canal seguinte.

Com uma API ou um agente anterior a esta mensagem (404 ou 409), o app renova por uma oferta nova aos 75 s, com a última imagem até a sessão nova desenhar a primeira.

#### Cabeçalho binário `UOSF`
Quadros de tela são transmitidos em mensagens binárias pelo mesmo canal `"screen"`. Cada quadro inicia com um cabeçalho fixo de 16 bytes em ordem big-endian (`>4sBBHHHI`), imediatamente seguido pelo payload: na versão 1, a imagem inteira em JPEG; na versão 2, os retângulos que mudaram.

| Offset | Tamanho | Campo | Tipo | Descrição e Limites |
|---|---|---|---|---|
| 0 | 4 bytes | `magic` | `4s` | Marca mágica ASCII fixa `UOSF` (`0x554f5346`). Mensagens binárias sem essa marca inicial são rejeitadas. |
| 4 | 1 byte | `version` | `uint8` | Versão do protocolo de quadro: `1` (imagem inteira) ou `2` (só em resposta a um `s.get` com `base`). Outras são rejeitadas. |
| 5 | 1 byte | `flags` | `uint8` | Flags reservadas para expansões futuras (fixado em `0`). |
| 6 | 2 bytes | `width` | `uint16` | Largura da imagem do quadro em pixels físicos (1 a 16.384; no agente limitada a `width` do `s.get`, máx 1920). |
| 8 | 2 bytes | `height` | `uint16` | Altura da imagem do quadro em pixels físicos (1 a 16.384). |
| 10 | 2 bytes | `sequence` | `uint16` | Número sequencial monotônico do quadro emitido pelo agente (`sequence & 0xFFFF`, 0 a 65535). |
| 12 | 4 bytes | `size` | `uint32` | Tamanho exato em bytes do que vem depois do cabeçalho (1 a 8.388.608 bytes / 8 MiB). |

- **Versão 2:** só responde a um `s.get` com `base` e leva os retângulos que mudaram: o mesmo cabeçalho de 16 bytes (largura e altura da imagem inteira, sequência, tamanho do que vem depois), a base e o número de retângulos (1 a 255), em 16 bits cada; para cada um, x, y, largura e altura em 16 bits e o tamanho do JPEG em 32; por fim os JPEGs, na mesma ordem. Tudo em big-endian. Todo retângulo cabe na imagem, e a soma dos pixels deles não passa dos dela.
- **Fragmentação em pedaços (chunks):** O payload completo (cabeçalho de 16 bytes + `size` bytes) é particionado em mensagens de até 16 KiB (`CHUNK_BYTES = 16.384`).
- **Montagem no receptor:** O cliente (`ScreenViewerFrameAssembler`) lê os 16 bytes da primeira mensagem para obter as dimensões, sequência e tamanho total, acumula os pedaços seguintes até somar `size` bytes e devolve o quadro completo para decodificação e exibição. Imagens puras sem o cabeçalho `UOSF`, com tamanho superior a 8 MiB ou com pedaços que ultrapassem `size` são rejeitadas.

### Protocolo do canal de arquivos (WebRTC `files` e cabeçalho binário `UOFF`)

Os bytes dos arquivos usam um canal próprio de label `"files"`, ordenado e confiável, aberto com o escopo exclusivo `files` de `pc.rtc.offer.v1` (com `parentSessionId` e o aparelho, como a tela). A primeira mensagem é a mesma do canal da tela, `{"k": "auth", "token": "..."}`; depois dela só há mensagens binárias, nos dois sentidos. Quem começa, retoma ou cancela é a nuvem (`pc.files.*`): o canal só leva os bytes de uma troca que o agente já aceitou.

O arquivo é dividido em blocos de 1 MiB (1.048.576 bytes; o último pode ser menor) e cada bloco em mensagens de até 16 KiB no total. Toda mensagem começa com um cabeçalho fixo de 36 bytes em ordem big-endian (`>4sBBH16sIQ`):

| Offset | Tamanho | Campo | Tipo | Descrição e Limites |
|---|---|---|---|---|
| 0 | 4 bytes | `magic` | `4s` | Marca ASCII fixa `UOFF` (`0x554f4646`). |
| 4 | 1 byte | `version` | `uint8` | Versão do protocolo, fixada em `1`. |
| 5 | 1 byte | `flags` | `uint8` | `0` (pedaço no meio do bloco) ou um só destes: `1` (`END`, último pedaço do bloco), `2` (`ACK`, confirmação), `4` (`ABORT`, interrupção). |
| 6 | 2 bytes | `length` | `uint16` | Bytes de conteúdo depois do cabeçalho, sem contar o SHA-256. |
| 8 | 16 bytes | `transferId` | `16s` | O `transferId` da troca, em bytes. |
| 24 | 4 bytes | `block` | `uint32` | Índice do bloco, a partir de 0. |
| 28 | 8 bytes | `offset` | `uint64` | Posição no arquivo do primeiro byte de conteúdo. |

- **Fim de bloco (`END`):** depois do conteúdo vêm 32 bytes com o SHA-256 do bloco inteiro. Quem recebe só grava o bloco depois de conferi-lo.
- **Confirmação (`ACK`):** quem recebe responde a cada bloco, sem conteúdo; `offset` é o total já gravado e conferido e `block` o bloco que começa ali. Se não avançou, o bloco foi recusado e quem envia volta para esse `offset`; até lá, quem recebe descarta os quadros que já vinham a caminho. No envio ao PC, o `ACK` com `offset` igual ao tamanho só sai com o arquivo já no nome final.
- **Interrupção (`ABORT`):** qualquer lado encerra a troca; o conteúdo é o código do motivo em ASCII (os mesmos do `error.code`, como `changed` ou `no_space`), com `block` e `offset` em 0.
- **Arquivo vazio ou já completo:** não há quadro de dados; a resposta da nuvem já traz `offset` igual ao tamanho.
- **Recusa:** marca, versão ou `flags` desconhecidas, tamanho que não bate, ou `transferId` que não é o da troca aberta encerram o canal. A troca pode ser retomada depois, do último bloco conferido.
