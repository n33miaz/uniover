# Connecting and sharing an air conditioner like a TV

A study, with no product code. The goal: any person opens "add", chooses the brand or the unit that was found, connects it and
shares it, and nobody who receives it sees the app or an account of the maker. Nothing is bought.

Sources were opened on 27 December 2026. **[read]** comes from a source or from the code of this repository, **[search]** was
seen only as the result of a search, because its page could not be opened from here, and **[hypothesis]** needs a real unit and
comes with its test. No real unit was used. The [ADRs](../../adr/README.md) win over this document if they differ.

## The answer in short

1. **Gree is the family that can reach the whole goal**, for units whose firmware still answers on the local network: no app and
   no account of the maker, not even for the first connection.
2. **LG has no proven way without the app of the maker and without touching the router.** One promising lead exists: naming the
   server during the setup. Request 1 below settles it with one real unit.
3. **If the lead holds, the LG server still needs a place to live.** The present host of the API cannot be it. A computer at
   home can, but only while it is on.
4. **Until then an LG unit works through the official cloud.** One person signs in to the maker once; the people who receive the
   unit never do.
5. **Midea, Tuya and Daikin answer locally, but their key comes from an account of the maker.** One person needs it once.
6. **Sharing can copy the TV almost whole.** What the TV does not have is a way to leave.

## Today

1. No code of climate exists on `develop`: no module, no route `api/v1/climate`, no family. The contract below is what sharing
   needs from it, not a description of it.
2. A TV is searched, paired and commanded by the phone app (`apps/mobile/android/.../tv/`) or by the agent. The page chooses who
   carries each command ([ADR 0047](../../adr/0047-tv-pelo-proprio-celular.md)).
3. A TV without a PC belongs to the account that registered it. The server keeps a hash of its identity and who uses it, and
   never talks to it (`Tv/Features/Tvs/TvsWithoutPc.cs`).
4. The owner shares by a single-use link (`Tv/Features/Sharing/TvShareLinks.cs`,
   [ADR 0043](../../adr/0043-de-quem-e-a-tv.md)). Each phone that receives the TV pairs with it by itself.
5. A person leaves a shared PC by `DELETE /pcs/{id}/membership`. A TV has no such route: only its owner removes people.
6. There is an Android app and no iPhone app. On an iPhone, a unit of the local network needs the agent.

## 1. By brand

"All computers off" assumes the Android app at home, on the same network, unless it says cloud. License is that of the code found.

| Brand | Free control | App or account of the maker for the first connection | All computers off | License | Certainty |
|---|---|---|---|---|---|
| LG | Official cloud with a [personal token][ha-lg]; or a [server that replaces it][rethink] | Cloud: both. Replacing server: neither | Cloud: yes, if the token is not kept on a computer. Replacing server: only if it is not a computer at home | [Apache-2.0][thinq]; [GPL-2.0][rethink]; phone setup [MIT][lg-android] | High for the paths, low for section 2 |
| Samsung | None accepted. The cloud API has a [monthly price][st-price] for individuals since late 2026 [search] | Local projects ask for [SmartThings once][windfull] | Local: yes | [GPL][windfull], [AGPL-3.0][sam-ve], [MIT][sam-bon] | Medium |
| Midea, Springer | Local network, TCP 6444 | Older units: app only, to join the Wi-Fi. V3: also [an account that has the unit][midea-token] | Yes | [MIT][msmart], [MIT][midea-local] | High for Midea. Springer in the same family: not confirmed |
| Gree | Local network, UDP 7000 | [Neither][gree-ap] | Yes, except the [cloud-only firmwares][gree-cloud] | [GPL-3.0][greeclimate], [GPL-3.0][gree-remote] | High for the protocol. Models sold in Brazil: not confirmed |
| Elgin | Depends on the [module][elgin]: "Elgin Smart" is Tuya, local; "Elgin Air" is AUX, cloud only | Both, in the two cases | Tuya: yes. AUX: cloud | [MIT][elgin] | Medium: one project |
| Electrolux | [Official cloud API][electrolux], with a key [search] | Both | Cloud | Not checked | Low: Brazilian models not confirmed |
| Philco | Tuya in one series, by [one old report][philco] [search] | Both | Yes, if Tuya | [MIT][tinytuya] | Low |
| TCL | [Cloud of the app][tcl]; a [local project][tcl-local] for one model [search] | Cloud: both. Local project: neither, by its author | Cloud; local: yes | [MIT][tcl] | Low |
| Hisense | Local for the [AEH-W4A1 module only][hisense]; [cloud][connectlife] for the newer ones | Local: not found. Cloud: both | Yes, or cloud | [Apache-2.0][hisense], [GPL-3.0][connectlife] | Medium |
| Daikin | Local network, TCP 15914, by the [official integration for Brazil][daikin] | Both, once: the app shows the key of the unit | Yes | [MIT][daikin] | High |
| Fujitsu | Local network, [with the id of the unit][fujitsu], which is in the name of its own Wi-Fi | Control: neither. First connection: not found | Yes | [MIT][airstage] | Medium. Models sold in Brazil: not confirmed |

Notes that change a decision:

- **Midea.** The README of `msmart-ng` says that the token of a V3 unit comes [without a personal account][msmart]. The larger
  integration says the opposite today: the token is given only to [a personal account with the unit in it][midea-token], and
  the maker may close that service. Plan for the second. A token already saved keeps working.
- **Samsung.** The local projects sign in with a credential that is not the owner's. That is refused here.
- **Tuya.** The key of the unit comes from a developer project linked to the account, whose [free trial ends after a
  month][tinytuya] and has to be extended to read the keys of new units. Pairing again changes the key.
- **Any brand without a row that serves:** infrared, rows 3 and 7 of [modules.md](modules.md). It needs neither app nor account.

## 2. LG without the app of the maker

### The facts, checked

| Fact given | Result |
|---|---|
| The unit accepts no local command and keeps a connection to its server | Confirmed: [no listening port after the setup][w-home] |
| Setup without app or account: join the network of the unit, TLS to port 5500, five commands | Confirmed for ThinQ2 ([protocol][w-setup], [tool][setup-ts]). ThinQ1 uses another format, and [one variant of the RAC_056905_WW][setup-ts] uses port 9000 |
| `common.lgthinq.com:443` has to lead to the replacing server | Confirmed as the documented way ([installation][w-install]), needed only at the first connection. Some units ask for a [regional name][i104] instead |
| Afterwards it uses the name it was given | Confirmed ([provisioning][w-cloud]). It has to be a name that ordinary DNS answers: not an address, not `.local` |
| The official app stops reaching it until the Wi-Fi is set again; a bridge forwards to the maker | Confirmed ([installation][w-install], [bridge][w-bridge]). The bridge needs an account of the maker |
| `RAC_056905_WW` has a high level of support, with S3NW18TZXBA in the tests | Confirmed ([list][lg-list], [test][lg-test]) |
| The sign-in page of ThinQ Connect is for partners | Confirmed only by [search][lg-partner]: LG says it is for its business partners |

### Who can be the server that is always on

The unit makes two outgoing connections: HTTPS (443) for the setup, and MQTT over TLS (8883) for everything after it, with a
certificate that the server gave it ([provisioning][w-cloud]). [Some units accept no other ports][lg-config].

| Server | Works with every computer off | Verdict |
|---|---|---|
| The agent on a computer at home | No: not even the phone in the same room controls the unit | Possible. It opens two ports to the home network, which needs an ADR and a rule in the firewall. At least [one newer washer firmware][i423] never opened MQTT to a private address |
| The API on its present host | - | No. The host takes only [web traffic][render-mqtt] from the internet [search], and MQTT on 8883 is not that. The free service also [stops after 15 minutes][render-sleep] without traffic [search] |
| The phone | - | No. It leaves the home, and an app cannot stay a server all day |
| A free virtual machine | Yes, also away from home | The only one that meets the goal. It is one more service to run and protect for every home. Oracle, the one looked at, [may take back an idle machine][oracle] and [halved the free size in 2026][oracle-half] [search] |

### Reaching it without changing the router

| Way | What is known | State |
|---|---|---|
| **Name the server in the setup.** `getDeviceInfo` accepts `apiServer` and `mqttServer` | The wiki lists both as optional and [does not know if they avoid the question to the maker][w-setup]. On 27 December 2026 one report, on a washer with the LCW-007 module, says the first connection [went straight to the server given][i426], after a DNS question for the usual name. The servers given were those of LG. The page of the wall units names [the same module][w-rac] | **Best lead.** Not proven with another server nor with an air conditioner |
| **Hotspot of the computer, only during the connection.** It has the name and password of the home Wi-Fi and answers the name of the maker with its own address; when it goes off, the unit finds the router | Two reports say that Windows [answers from its hosts file][hotspot-1] to the devices of the hotspot, and one of them that a device with [its own DNS ignores it][hotspot-2]. The redirect is [not needed after the first connection][w-install] | Each piece has a report, the whole has none. It needs a Wi-Fi card, an administrator, and the name and password that [ADR 0032](../../adr/0032-internet-da-tv-pelo-hotspot-do-pc.md) keeps away from the agent |
| **Hotspot of the phone** | No documented way was found for an app to choose what its hotspot answers for a name | None |
| **Region or country in the setup** | It only changes the [first part of a name of the maker][setup-ts] | Does not serve |

**There is no proven way today.** The first row costs nothing to the person if it works. The second is the reserve, only if the
first fails and a home without a server in the cloud is acceptable.

Two cautions for whoever builds it:

- **Never give a new address for the messages of the setup.** The unit keeps it, and may [stop working with the official
  service][w-cloud] afterwards.
- **Use the facts, not the code.** `rethink` is GPL-2.0, and the license here is proprietary. The [Android setup
  app][lg-android] of the same author is MIT, and may be reused with its notice.

## 3. The families of the local network

| | Gree | Midea | Tuya | Daikin (Brazil) |
|---|---|---|---|---|
| Finds units by | Broadcast, UDP 7000 | [UDP 6445 and 20086][midea-find] | [Broadcast][tinytuya] | [mDNS][daikin] |
| Key of the unit | [The unit gives it][gree-remote] when asked | None in V2; from an account in V3 | From an account | From the app |
| Joins the home Wi-Fi without the app | [Yes, one message][gree-ap] | Not found | Not found | Not found |
| Encryption | AES, [two variants][gree-cipher] | Own | Own, by version | Not checked |

**They fit the shape of the TV families, not inside `TvFamily`.** That interface speaks of keys, apps, inputs and a question on
a screen. An air conditioner has a state: power, mode, degrees, fan. The new interface is smaller: search, connect, prove,
identity, read the state, apply a state, forget.

| Phone app | |
|---|---|
| Shared as it is | `Dialer`, `KeystoreVault`, `SealedFile`, `Deadline`, `SlidingLimit`, the search of a port in the /24, the checks of the origin of the page |
| Shared after becoming visible outside `tv.core` | `AndroidNetwork`, the search limits and the hash of `TvIdentity` |
| New | A question and answer over UDP with a time limit; the plugin `UniOverClimate`; the family; joining the network of the unit |

- **The network of the unit is a special case.** There the unit is the gateway, and `AddressRules` refuses the gateway on
  purpose. The setup needs its own rule, valid only for the network that the person just accepted, and never a wider one.
- **Joining it** uses [`WifiNetworkSpecifier`][wifi-spec]: Android 10 or newer, a question of the system to the person, and no
  internet meanwhile. The app supports Android 8 and 9, where the person changes the Wi-Fi in the settings.
- **Agent.** The same split: a new port beside `ports/tv_driver.py`, one adapter per family, new messages `climate.*`.
  `msmart-ng` (MIT) can be a dependency. `greeclimate` (GPL-3.0) cannot, so Gree is written from the protocol in both.
- **Order.** Phone first: it works with every computer off. The agent adds control from away from home and from an iPhone.

## 4. Sharing

| Step | As in the TV | New for a unit |
|---|---|---|
| Invite | Single-use link, 48 h, at most 5 waiting, the secret shown once, confirmation of the owner | - |
| Accept | The account signs in and accepts; every refusal has one answer (410) | - |
| Permission | The module, `module:climate`, given by the administrator | One level only: who receives uses everything and manages nothing |
| Leave | - | `DELETE /units/{id}/membership`, as in the PC |
| Take back | The owner removes the person. A phone forgets the unit at its next contact with the server | - |

**Who carries the command decides what the other person needs.**

| Unit | The person who receives |
|---|---|
| Gree | Their phone connects to the unit by itself, as with a TV. Nothing secret is shared |
| Midea V3, Tuya, Daikin | Their phone would need the key of the owner. At first only the agent of the owner carries these, so the key stays there |
| LG | The holder of the token, or the replacing server, carries every command. The token is never in an answer of the API |

**What `api/v1/climate` needs.** Names are proposals; the lanes that build the module decide them.

| Route | Who |
|---|---|
| `GET /units` with `owned`, `family`, `carriers` (`phone`, `agent`, `cloud`) and the last state | Account with the module |
| `POST /units` with `name`, `family`, `deviceHash`; answers the known unit when the hash repeats | Account with the module |
| `PATCH /units/{id}`, `DELETE /units/{id}` | Owner |
| `GET /units/{id}/members`, `DELETE /units/{id}/members/{userId}` | Owner |
| `POST`, `GET /units/{id}/share-links`, `DELETE /units/{id}/share-links/{linkId}` | Owner |
| `POST /share-links/accept` | Account with the module |
| `DELETE /units/{id}/membership` | The person who received it |
| `POST /units/{id}/state` with the whole state | Owner and members; only for `agent` and `cloud` |

- **The owner is a column of the unit**, as in a TV without a PC. It never comes from the PC, because a unit may have none and one
  PC may carry several.
- **The state is sent whole.** Two people pressing at once end in one of the two states, never in a mixture.
- **A unit that is not of the account** answers 404, as an id that does not exist.
- **Reuse.** The link of the TV and that of the PC are already two copies of the same idea. The third is the moment to move the
  secret, its hash and its shape to `BuildingBlocks`. The tables stay one per module
  ([ADR 0009](../../adr/0009-postgres-schema-por-modulo.md)).

## 5. The screens

The words follow those of the TV (`tv/ui/tv-add-flow.html`, `tv/pages/share-join.page.ts`).

### Who connects

| # | Screen | Words |
|---|---|---|
| 1 | Search starts by itself | "Procurando aparelhos de ar" |
| 2 | Found | "Toque no seu ar-condicionado" and "Ele fica salvo na sua conta." |
| 3 | None found | "Não achei nenhum" and "Ligue o ar na tomada e deixe o celular no Wi-Fi da casa." Buttons: "Procurar de novo", "Escolher a marca" |
| 4 | Brand | "Qual é a marca?" A brand with no way says: "Ainda não dá para conectar esta marca." |
| 5 | Unit not on the Wi-Fi yet (Gree) | "Ponha o ar em modo de conexão" and "No controle dele, segure MODE e WIFI por 5 segundos." |
| 6 | Home Wi-Fi | "Qual é o Wi-Fi da casa?" and "A senha vai direto para o ar. O UniOver não a guarda." |
| 7 | The question of Android | Before it: "O Android vai pedir para usar a rede do ar. Toque em Conectar." |
| 8 | Waiting | "O ar está entrando no Wi-Fi..." |
| 9 | LG through the cloud | "Quem cuida do ar entra na LG uma vez" and "As outras pessoas não precisam de conta." |
| 10 | Name | "Onde ele fica?" with "Sala", "Quarto", "Cozinha" |
| 11 | Done | "Pronto. Seu ar está no UniOver." Buttons: "Abrir o controle", "Compartilhar" |

Failures say what to do, as in `tv-add-failure.ts`: "O ar não respondeu. Veja se ele está na tomada e tente de novo."; "O ar não
entrou no Wi-Fi. Confira a senha e use a rede de 2,4 GHz."; on a browser, "Conecte pelo app. Nele, o celular acha o ar sem
computador."

### Who receives

| # | Screen | Words |
|---|---|---|
| 1 | The link | "Um Ar-Condicionado para Você" and "Alguém compartilhou um ar-condicionado com você. Aceite para usar com a sua conta." Button: "Aceitar o Ar" |
| 2 | A link that is over | "Este link não vale mais. Peça outro a quem compartilhou." |
| 3 | First opening, at home | Nothing to do: the phone finds the unit and connects by itself. Meanwhile: "Achando o ar nesta rede..." |
| 4 | Away from home, with nobody to carry the command | "Este ar funciona no Wi-Fi da casa dele." |
| 5 | Leave, in the menu | "Sair deste ar?" and "Ele some da sua lista. Para voltar, peça outro link." Buttons: "Ficar", "Sair" |

The owner sees "Quem Usa Este Ar" and, when removing, "Remover o acesso? O ar sai da lista desta pessoa."

## 6. The first three to build

| # | Request | Why in this place | Size |
|---|---|---|---|
| 1 | Ask an LG unit if it accepts the server named in the setup | It decides if LG can reach the goal at all, with no product code | Small |
| 2 | Share, leave and take back a unit | Every family needs it, whoever carries the commands | Medium |
| 3 | Gree by the phone, from the box to the control | The first family that reaches the whole goal | Large |

| # | Files | Risk | How to undo | How to prove |
|---|---|---|---|---|
| 1 | New `apps/agent/tools/probe_lg_setup.py` and `apps/agent/tests/test_probe_lg_setup.py` | The unit leaves the official app until it is set again: say so before starting and ask for a yes | Set the unit again in the official app; delete the tool | An LG wall unit, a router with no change: which name and which server it calls first |
| 2 | The module `Climate` of the API and its tests, `AccessGrants.cs` with its migration, `contracts/http/`, `apps/web/src/app/modules/climate/` | A person sees a unit of another account: one check of the owner for all routes | Module off in the settings; the tables stay unused | Two accounts and one real unit: accept, use, leave, accept again, be removed |
| 3 | New package `climate/` in the Android app and its tests, the manifest, `climate/data/transport/` in the web | A firmware that answers only to the cloud: say it, and offer nothing that fails | The plugin stops offering the family | A Gree unit reset to factory, a phone with no app of the maker, every computer off |

### 1. Ask an LG unit if it accepts the server named in the setup

> Write `apps/agent/tools/probe_lg_setup.py`, a tool run by hand, outside the agent and its installer. It has two commands.
> `listen` opens TLS on ports 443 and 8883 with a certificate made for the run and kept only in memory. It prints, in order, each
> connection with the name asked and the path, and never the body. On 443 it answers the few questions of the setup that the
> public wiki of `rethink` describes. On 8883 it speaks no MQTT: a connection that arrives there is the answer wanted. `setup`
> talks to a unit whose network the computer has already joined: it sends `setDeviceInit`, `getDeviceInfo` with `apiServer` and
> `mqttServer`, `setCertInfo`, `setApInfo` and `releaseDev`. Before the first one it says that the official app will lose the
> unit until it is set again, and waits for a typed yes. The password of the Wi-Fi is asked without echo and is never printed or
> stored. Write from the description of the protocol; copy no code of `rethink`. Use only what the agent already depends on.
> Write the tests first, with a fake unit on loopback: the order of the commands, both server fields present, a refusal in the
> middle ends the setup, nothing sent without the yes, no password in the output.
>
> With a real unit, in a home whose router was not changed, run three times. A: a public name that leads to a machine of
> the tester on the internet. B: a public name that leads to the private address of the computer. C: as A, on a router of the
> tester that blocks the name of the maker. The lead is proven if in A the unit reaches both ports of `listen` and no redirect
> existed. B says if a computer at home can be the server. C says if the name of the maker is needed at all. If A fails, record
> it here and go to the hotspot of section 2.

### 2. Share, leave and take back a unit

> Start only when the module of climate is on `develop`, and follow its names. Give the unit an owner account and add the
> members and the links of section 4, with the rules of `TvShareLinks.cs`: 256-bit secret, only its SHA-256 stored, one use,
> 48 h, at most 5 waiting, one answer for every refusal, the owner checked again at the acceptance, and a person who was removed
> does not come back with an older link. Move the secret, its hash and its shape from the TV and the PC to `BuildingBlocks` in a
> first commit with no change of behaviour. Add `module:climate` to the permissions with its migration and its text. Add the
> route to leave, as `DELETE /pcs/{id}/membership`. In the web, copy the shape of `share-join.page.ts` and `tv-share-sheet.ts`
> with the words of section 5; the secret stays in the fragment and leaves the address at once. Write the tests first: two
> people with one link end with one member; a member gets 404 on every route of the owner; leaving twice changes nothing; the
> token of a cloud family is in no answer. Off by default until the module has its screen.

### 3. Gree by the phone, from the box to the control

> In the Android app, add the package `climate` with a small interface (search, connect, prove, identity, read, apply, forget)
> and the family `gree`, and the plugin `UniOverClimate` with the same guards as `UniOverTv`: the origin of the site, opaque ids,
> closed lists, codes as errors, nothing logged. Do not change `TvFamily`. Make visible only what is needed from `tv.core`.
> Search by broadcast on UDP 7000 inside the present network, ask the unit for its key and keep it in the encrypted file.
> Support both encryptions. A state is read back after it is applied; an answer that did not come is shown as uncertain and never
> sent again by itself. For a unit that is not on the Wi-Fi yet, ask Android for its network with `WifiNetworkSpecifier`, send the
> name and the password once, and release the network in every ending. The rule that allows the gateway exists only there and
> only for that network; `AddressRules` does not change. The password never goes to the page after the send, to the server or to a
> file. Write from the description of the protocol; copy no code of `greeclimate` or `gree-remote`. Write the tests first, with a
> fake unit as `FakeRoku` is: search, both encryptions, an answer of another address ignored, a late answer, a unit that
> answers only to the cloud, the network released after a failure. In the web, the carrier follows `native-carrier.ts`.
>
> With a real unit reset to factory: connect it from the app with every computer off and no app of the maker on the phone,
> change the four parts of the state and compare with the panel, cut the internet and repeat, then share it and repeat on a
> second phone. Write down the firmware of the unit: it says which models sold in Brazil the family serves.

## Hypotheses

| Hypothesis | Test |
|---|---|
| An LG wall unit goes to the server named in the setup | Request 1, run A |
| It accepts a server with a private address | Request 1, run B |
| A unit connected through a hotspot moves to the router with the same name and password | Only if run A fails: a hotspot made by hand, then off; see if the unit answers through the router |
| The Gree units sold in Brazil answer on the local network | Request 3; before it, a scan of UDP 7000 in a home that has one |
| Springer units are of the Midea family | `msmart-ng discover` in a home that has one |
| The Philco and Elgin units with Tuya give their key | `tinytuya scan` shows the unit; the key needs the account |

## Refused

| Idea | Reason |
|---|---|
| Asking the person to change the DNS of the router | It is what the goal excludes, and a wrong value leaves the home without internet |
| A credential that belongs to the maker or to a shared account of a library | It is not of the person who owns the unit, and may stop at any time |
| The password of the maker typed in the app | The official token gives the same and can be cancelled alone |
| Copying from `rethink`, `greeclimate` or `gree-remote` | Their licenses conflict with the one of this repository |
| Changing the firmware of a unit | It may break the unit, and the person did not ask for that |
| The phone as the LG server | The unit stops when the phone leaves the home |
| The LG server as the first request | It has no use before run A, and its place is not decided |

[rethink]: https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203
[setup-ts]: https://github.com/anszom/rethink/blob/188822c373ba319789416618ec2be0c0adba0203/rethink-setup.ts
[lg-config]: https://github.com/anszom/rethink/blob/188822c373ba319789416618ec2be0c0adba0203/config.jsonc
[lg-list]: https://github.com/anszom/rethink/blob/188822c373ba319789416618ec2be0c0adba0203/docs/supported-appliances.md
[lg-test]: https://github.com/anszom/rethink/blob/188822c373ba319789416618ec2be0c0adba0203/tests/cloud/devices/RAC_056905_WW.S3NW18TZXBA.test.ts
[lg-android]: https://github.com/anszom/rethink-setup-android/tree/272e8117e6329d7ed26f9e92c562ddde2c529e30
[w-home]: https://github.com/anszom/rethink/wiki
[w-setup]: https://github.com/anszom/rethink/wiki/SetupProtocol:JSON
[w-cloud]: https://github.com/anszom/rethink/wiki/Thinq2CloudProtocol
[w-install]: https://github.com/anszom/rethink/wiki/Installing-rethink%E2%80%90cloud
[w-bridge]: https://github.com/anszom/rethink/wiki/Bridge
[w-rac]: https://github.com/anszom/rethink/wiki/Appliance:RAC_056905_WW
[i104]: https://github.com/anszom/rethink/issues/104
[i423]: https://github.com/anszom/rethink/issues/423
[i426]: https://github.com/anszom/rethink/issues/426
[thinq]: https://github.com/thinq-connect/pythinqconnect
[ha-lg]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/lg_thinq.markdown
[lg-partner]: https://thinq.developer.lge.com/en/cloud/docs/thinq-connect
[render-mqtt]: https://community.render.com/t/render-cloud-services-can-support-for-mqtt/18126
[render-sleep]: https://render.com/docs/free
[oracle]: https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
[oracle-half]: https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/
[hotspot-1]: https://github.com/wesbos/photo-frame-dashboard/issues/261
[hotspot-2]: https://github.com/crosspoint-reader/crosspoint-reader/issues/3775
[wifi-spec]: https://developer.android.com/develop/connectivity/wifi/wifi-bootstrap
[st-price]: https://www.sammobile.com/news/smartthings-api-access-will-soon-require-a-5-monthly-payment/
[windfull]: https://github.com/leobrqz/Windfull/tree/b80c6650eca9635b861bd5f8e5b18085463f415e
[sam-ve]: https://github.com/VE1NO/ha-samsung-ac-local/tree/581b3be17ba350f582769e1b96e56fe484e238e1
[sam-bon]: https://github.com/bonzanni/ha-samsung-ac-windfree/tree/84d73145075cc55d30797c858b222f44383c125d
[msmart]: https://github.com/mill1000/midea-msmart/blob/e92efc5166d3bdaad43993cf63828a272dd65616/README.md
[midea-find]: https://github.com/mill1000/midea-msmart/blob/e92efc5166d3bdaad43993cf63828a272dd65616/msmart/discover.py
[midea-local]: https://github.com/midea-lan/midea-local/tree/9281cb5327511b07747aa9bab92e5a4cb16b3dea
[midea-token]: https://github.com/wuwentao/midea_ac_lan/blob/e561fe63c06e1fa82ea00ecba9aa232f3af56628/README.md
[greeclimate]: https://github.com/cmroche/greeclimate/tree/ad9efaf183b3829ab0dbe0366b2a3fd59bbe1584
[gree-cipher]: https://github.com/cmroche/greeclimate/blob/ad9efaf183b3829ab0dbe0366b2a3fd59bbe1584/greeclimate/cipher.py
[gree-cloud]: https://github.com/cmroche/greeclimate/blob/ad9efaf183b3829ab0dbe0366b2a3fd59bbe1584/docs/CLOUD_ONLY_FIRMWARE.md
[gree-remote]: https://github.com/tomikaa87/gree-remote/blob/828c9ec77f25d4475cfca63dd5eb81128dbc24a0/README.md
[gree-ap]: https://github.com/miklosbagi/gree-hvac-mqtt-bridge/blob/fb79ae2a1169de560420d5f23e880f6cc9a300e0/README.md
[elgin]: https://github.com/marcusmenini97/AC-Menu-Bar/blob/a6dc00a03fd91477a581c4df973c36f2a56b97cb/README.md
[electrolux]: https://www.home-assistant.io/integrations/electrolux/
[philco]: https://homeassistantbrasil.com.br/t/modelos-de-ar-condicionado-com-integracao-facil-no-home-assistant/8425
[tinytuya]: https://github.com/jasonacox/tinytuya/blob/ecd904fa28ab9dfb7d6d918b255817eb51d3d455/README.md
[tcl]: https://github.com/nemesa/ha-tcl-home-unofficial-integration/tree/fdba4d7a0b8213f4f68a74b4ce0f932343802b6b
[tcl-local]: https://community.home-assistant.io/t/tcl-intelligent-ac-custom-integration-for-home-assistant-hacs/1011527
[hisense]: https://github.com/bannhead/pyaehw4a1/tree/4c4cb5d139a700d161e542eca1c40a44d72590c0
[connectlife]: https://github.com/oyvindwe/connectlife-ha/tree/887138557b242fc608b33c10707027d33b16a391
[daikin]: https://github.com/daikin-br/ha-custom-integration/tree/ace39a644caa23924f3277c29acfc26606bd9122
[fujitsu]: https://github.com/danielkaldheim/ha_airstage/blob/79be925d20e9a6c7d41377dd37e9de5938db10b8/README.md
[airstage]: https://github.com/danielkaldheim/pyairstage/tree/6f1973404621fbe5e7f008276fcee4519ae09fa7
