# Connecting an air conditioner directly

A study, with no product code. It opens three doors that [air-conditioner-pairing.md](air-conditioner-pairing.md) ("the first
study") left closed: Matter, the code printed on the unit, and what people proved with real units. The goal is the same: a
person connects a unit in the app, by search or with the camera, with no app and no account of a maker, and nobody can end the
access later. Nothing is bought.

Sources were consulted on 27 December 2026. **[read]** comes from a source that was opened or from the code of this repository.
**[search]** was seen only as the result of a search: most sites of makers, forums and certification lists could not be opened
from here, so those claims are weaker. **[hypothesis]** needs a real unit. No real unit was used.

## The answer in short

1. **Matter is the only way that meets the whole goal for any brand, and no unit sold in Brazil was found with it.** No LG wall
   unit has it in any source found, from the factory or by an update.
2. **An app can be the controller by itself.** Android and iPhone allow it, and for a unit on Wi-Fi nothing else has to stay on
   while the phone is at home. Releasing it as a Matter product asks for membership of the alliance.
3. **The camera saves nothing today.** Only a Matter code holds what is needed to connect. The codes of the makers identify the
   unit, and what they hold is published only for Samsung.
4. **LG wall units of the Brazilian market already answer to the server that replaces the cloud.** The two models asked about
   have no report. No report on a wall unit avoids the change in the router during the setup.
5. **Midea is the one with a clock.** A key already kept goes on working, but the maker is closing the services that give it.

## 1. Matter

### What each system offers

| | Android | iPhone |
|---|---|---|
| Reads the code and connects | Google Play services show the screens and [hand the unit to the app][g-commission] [search] | [`MatterSupport`][a-support] shows the screens and calls the app with the content of the code [read] |
| Controls afterwards | The app, with the open library of the alliance ([example][nordic]) [read] | The app, with [`Matter.framework`][a-onboard] and its own certificates [read] |
| Without the company of the system | Yes: [CHIPTool][chiptool] reads the code and connects with the stack inside the app [read]; [one small app][matterble] does it for Wi-Fi units, with no list of units proven [read] | No other way was found |
| What it asks | Play services, a Google account ([example][nordic]) [read], the app [registered in the console of Google][g-commission] [search] | A native app, which does not exist here, and [membership of the developer program][a-program] to distribute it [read] |
| Central device of the brand | [Not needed][g-sample] in the sample of Google [search] | Not stated in the pages opened |

- **An app of who is not a member.** Nothing in the pages opened blocks it by technique: the app makes its own certificates, and
  the check during the connection is [of the unit, not of the app][ha-uncert] [read]. The rule is of another kind: `matter.js`
  says that [releasing a controller as a Matter product needs membership and certification][mjs-cert] [read]. Before any release,
  ask the alliance if an app that uses no Matter name or logo is a "product". No answer was found.
- **What stays on.** On Wi-Fi: only the router. A Thread unit also needs a [border router][ha-matter] [read]. From away from
  home, something at home has to carry the command: the agent.
- **Phone or agent.** Both can. The phone is first: it has the camera and Bluetooth, and works with every computer off. The
  agent can be added as a second controller of the same unit, which Matter [allows][ha-matter] [read].

| Library | License | State |
|---|---|---|
| [connectedhomeip][chip] (C++, Android and Apple) | Apache-2.0 | Active. Its examples are "not production-ready" [read] |
| [matter.js][mjs] (Node.js) | Apache-2.0 | 0.18.2 on [13 December 2026][mjs-npm]. React Native is experimental [read] |
| [matterjs-server][mjs-server] | Apache-2.0 | Active, certified as a controller. It needs Node.js beside the agent, which is Python [read] |
| [python-matter-server][pms] | Apache-2.0 | Archived on 23 June 2026 [read] |
| [Sample apps of Google][g-samples] | Apache-2.0 | Archived on 2 May 2025 [read] |

### Which units have it

| Brand | Sold in Brazil | Elsewhere |
|---|---|---|
| LG | None found. The [pages of the models][lg-br] name ThinQ, Google and Alexa [search] | No unit found. What is certified is [the ThinQ app][lg-csa], as a controller [search] |
| Midea | None confirmed. The [AI Ecomaster][midea-eco] is said to work with "Apple, Google and Amazon", without the word Matter [search] | Window and portable units [certified][catalog]. A [guide from another market][midea-au] says "Works with Matter" on a unit with ECOMaster [search] |
| TCL, Hisense | None found | Window and portable units: TCL [H5P44W][tcl-matter], Hisense [window][hisense-csa] [search] |
| Panasonic | None found | Wall units [CS/CU-EU12AKY5FM and CS/CU-HU18AKYF][panasonic] [search] |
| Samsung, Gree, Elgin, Philco, Electrolux, Daikin | None found | None found |

"None found" is not "none exists": the lists of the alliance could not be opened. The Ecomaster is the best lead, and
request 1 tests it.

## 2. The code on the unit

| Brand | What the code holds | Does our camera save a step? |
|---|---|---|
| Any, with Matter | The [Matter code][a-support], starting with `MT:`: all that is needed to connect [read] | **Yes, all of them.** The screens of Android and iPhone already read it, so the app needs no camera of its own |
| LG | Content not published. It is on units made [since January 2022][lg-qr]; without it, the app takes the serial number [search] | No. The network of the unit is found by its name, and its password [follows from that name][w-setup] [read] |
| Samsung | An address with the [maker, the onboarding id and the serial number][st-qr]. No key [read]; that air conditioners use the same form is a [hypothesis] | No: no accepted way uses it |
| Midea | Content not found. It is [on the Wi-Fi module][midea-faq], whose network is `net_ac_` and four characters [search] | No: a search on the network [gives the serial number][msmart] [read], and the key comes from the account |
| Gree | Content not found. The network of the unit is named by [the end of its MAC address][gree-app] [search] | No: the search finds it and the unit gives its key |
| Hisense | In the same app, the code of other appliances has an [identifier that can be typed instead][connectlife-qr] [search] | No: it only names the unit to the cloud |
| Electrolux | [Identifies the product][electrolux-qr] [search] | No |
| TCL | A code [in the manual][tcl-qr]; content not found [search] | Not known |
| Elgin | The app asks for one, and [owners do not know where it is][elgin-qr] [search] | Not known |
| Philco | Not found | Not known |
| Daikin | None used in Brazil: the key comes from [a menu of the app][daikin] [read] | No |

**So there is no reader to build now.** It would also cost more than a screen: the site refuses the camera
(`SecurityHeaders.cs`, `camera=()`) and the Android app leaves the `CAMERA` permission out on purpose. If one code of each
brand is ever photographed, erase the serial number before keeping it.

## 3. What people proved

### The two models asked about

| | S3NQ24K231C | S4NW09WA51A |
|---|---|---|
| What it is | [Cooling only, 24,000 BTU/h][m-24] [search] | [Heat and cool, 9,000 BTU/h][m-09] [search] |
| Controlled without the cloud | **Nobody reports it** | **Nobody reports it** |
| Nearest report | `S4NW24K231E`: [`RAC_056905_WW`, its display added from a real capture][p216] [read] | `S4NW12JA31A`: [`RAC_056905_WW`, its display switched by hand and confirmed][p199] [read] |
| Wi-Fi module | Not reported | Not reported. Only the [main board][m-09b] is listed [search] |

The family that the server sees is probably `RAC_056905_WW` for both [hypothesis]. Do not trust the name: `S3NW09AA31C` is
`RAC_056905_WW` and [`S3NW09AA31D` is `RAC_0B0001_WW`][ha-167433] [read]. The test is one call: the official list of units
gives the family. `rethink` puts [both families in the same row][lg-list], with a high level of support.

### LG wall units, elsewhere

| Report | What it proves |
|---|---|
| [Two units of the Brazilian market][p274], 8 November 2026 | They answer to the replacing server. Family `RAC_056905_WW`, module `RTK_RTL8711am` (the chip of the [LCW-007][lcw7]), firmware `clip_hna_v1.9.237`. The report does not say if its bridge to the maker was on [read] |
| [Two wall units][d61], 31 May 2026 | About one minute of setup each. The name of the maker was redirected **only during the setup**; the redirect was then turned off and both kept working, for the first day at least [read] |
| [A unit that never connected][i354], 25 November 2026 | It refuses a DNS answer with a lifetime of zero, and asks public DNS servers when the router fails [read] |
| [Setup that ended by itself][i317], 16 November 2026 | A new unit leaves after a few minutes if the server does not send `newProvisioning`. Fixed there [read] |
| [Units with the older protocol][i70], since June 2026 | The same family name can speak ThinQ1, on port 9000. [Six units][p185] were then supported [read] |
| [A washer that refuses private addresses][i423], 24 December 2026 | It opened MQTT only to a public address. No wall unit reports this [read] |

**Two facts change the first study.** The server in the setup needs a DNS name with a lifetime above zero, so `listen` of the
setup probe should check it. And a server that omits `newProvisioning` looks like a unit that refuses it.

### Where else

| Place | Result |
|---|---|
| Home Assistant, Brazilian forum | LG works [by the cloud, "it is not local"][ha-br]. No report without it [search] |
| Home Assistant, issues | A [unit sold in Brazil][ha-171794] works by the official cloud as `RAC_056905_WW` [read] |
| openHAB, Homebridge | [Three units][openhab] by the cloud of LG [search]; Homebridge [reads and does not command][homebridge] one of them [search] |
| ESPHome | Local, by wire, on the [port of the wall controller][esphome] [search]. It needs a board, so it is out |
| Reddit, ioBroker, XDA | Nothing found by search. The sites could not be opened |

## 4. How long each way lasts

| Way | Who can end it | What already ended |
|---|---|---|
| Matter, own stack in the app | Nobody, once connected | Two libraries were archived (section 1); each has a successor |
| Matter, by Play services | Google, for new units only [hypothesis] | - |
| Infrared | Nobody | - |
| LG, replacing server | LG, by a firmware that refuses it. A unit that no longer speaks to LG gets none from it, except [through the bridge][w-bridge] [hypothesis] | Nothing found |
| LG, official token | LG, or the owner by deleting it | The **unofficial** way: since [20 May 2026][i961] LG blocks accounts for 24 hours, and [points to the official one][ollo] [read] |
| Samsung, cloud | Samsung | New tokens last 24 hours [since 30 December 2024][st-auth]; free access ended on [15 December 2026][st-end], and the paid plan is [not sold in Brazil][st-br] [search] |
| Midea, local with a kept key | Midea, by a firmware without the present local protocol: it [may move to a new one][midea-lan] | [NetHome Plus refuses every unit since August 2026][breeze]; the maker [may close the rest][midea-lan] [read] |
| Gree, local | Gree, by firmware | [Newer builds of four modules answer only to the cloud][gree-cloud], as of 17 October 2026 [read] |
| Daikin, local with the key | Daikin, for new keys | Its manual gives the cloud for [five years from the activation][daikin-manual] [search] |
| Tuya (Elgin, Philco), local with the key | Tuya, for new keys, and pairing again changes the key | The free project ends after a month (first study) |
| TCL, Hisense, Electrolux, cloud | The maker | No date found |

Reports about Midea disagree: in July 2026 [another project][ieco] saw NetHome Plus as the only one left. The later one is
used here. Both agree that a key already kept goes on working.

**The official token of LG:**

- **How long it is valid, and if it is renewed: not found.** The [page of LG about the token][lg-pat] could not be opened, and
  what the search shows of it gives no term. The [guide of Home Assistant][ha-lg] and the [library of LG][thinq] do not say
  it. Build as if it may end any day: a refusal asks for a new one.
- **It has to be made again** when [a unit is added later][muse], or when LG [adds a permission][t24] [read].
- **Terms: only second-hand.** One site that quotes LG says "personal and non-commercial purposes", and that a service for
  [other households needs written consent][terms] [search]. So one token per home, never one for several homes. If the other
  people of the same home are inside "personal" is not answered: the owner of the token has to read the terms when creating
  it, before sharing the unit. The app cannot promise it.

## 5. The answer by brand

| Brand | Best way that depends on nobody | Best way that works today | What is missing |
|---|---|---|---|
| LG | Replacing server, on a machine of the home | Official cloud, with a token | A setup without touching the router (request 1 of the first study), and where the server lives |
| Midea, Springer | Local, with the key kept, while the firmware stays | The same, after one use of an account | A way to get the key without an account. Not found |
| Gree | Local, while the firmware stays | The same, on firmware that still answers | Knowing which units sold in Brazil answer |
| Samsung | Infrared | Infrared | An accepted local way, or Matter in the unit |
| Elgin, Philco | Infrared; Tuya units local with the key | Tuya units: local with the key | The key without an account, and which models are Tuya |
| Daikin | Local, with the key kept | The same, after one use of the app | The key without the app |
| TCL, Hisense | Infrared; one local module each (first study) | Cloud of the app | A unit with Matter sold in Brazil |
| Electrolux | Infrared | Official cloud | Any local way |
| Any with Matter | Matter from the phone | None built | A unit to prove it with |

Infrared needs an emitter that the home already has: rows 3 and 7 of [modules.md](modules.md). It is one-way.

## 6. The first three to build

None of them is in the first study. Its request 1 still comes before all of these for LG.

| # | Request | Why in this place | Size |
|---|---|---|---|
| 1 | List what answers in a home | It says which units are Gree, Midea, Tuya, Daikin or Matter, and nothing else can be chosen well before it | Small |
| 2 | Midea by the agent, with the key asked once and kept | The service that gives the key is closing | Medium |
| 3 | Matter from the Android phone | Only after request 1 or a label shows one unit with it | Large |

| # | Files | Risk | How to undo | How to prove |
|---|---|---|---|---|
| 1 | New `apps/agent/tools/probe_climate_lan.py` and `apps/agent/tests/test_probe_climate_lan.py` | It prints data of the home: hide serial numbers and addresses | Delete the tool | A home with one unit of a known brand |
| 2 | New port beside `ports/tv_driver.py`, one adapter, `secret_store_keyring.py` as it is, the messages `climate.*`, the module `Climate` | The account of a person passes by the agent: only in memory, only for that request | Remove the family; the kept key is erased with it | A V3 unit: connect, cut the internet, command, restart the agent, command again |
| 3 | The package `climate/` of the Android app, a family `matter`, the build | The library is large and native; the rule of the alliance is not settled | Remove the family and the library | A unit with Matter reset to factory, every computer off, no app of the maker |

### 1. List what answers in a home

> Write `apps/agent/tools/probe_climate_lan.py`, a tool run by hand, outside the agent and its installer, in the shape of
> `probe_lg_setup.py`. It only asks and listens, for a fixed total time, inside the present private network: UDP 7000 (Gree),
> UDP 6445 and 20086 (Midea), the announcements of Tuya, and by mDNS the Daikin service, `_matter._tcp` and `_matterc._udp`.
> It sends no command, asks for no key and changes nothing in a unit. It prints one line per unit: family, version of the protocol,
> firmware when the unit gives it, and the last four characters of its identity. It ends with one `Verdict:` line per family. A
> Matter unit not yet connected announces itself by Bluetooth, so the text says that silence there proves nothing. Use only what
> the agent already depends on (`zeroconf`, `ifaddr`, `cryptography`). Copy no code of `greeclimate`. Write the tests first, with
> fake units on loopback: one of each family, an answer from outside the network ignored, a broken answer ignored, the time
> limit, no full identity in the output.

### 2. Midea by the agent, with the key asked once and kept

> Start when the module of climate is on `develop`. Search Midea units from the agent. A V2 unit connects at once. For a V3
> unit, explain that the maker gives the key only to the account that has the unit, and ask for that account once, in the page of
> the agent on the computer, never on the site. Use it in memory for one request, prove the key on the unit, keep only the key
> with `secret_store_keyring.py` and forget the account in every ending. Never use the account built into a library. This is an
> exception to the first study, which refuses the password of a maker because LG has a token; Midea has none, so write an ADR
> first and stop if it is refused. `msmart-ng` is MIT: compare it with writing the protocol, and record its size and its
> dependencies. A unit already connected never asks the cloud again. Write the tests first: a key that the unit refuses is not
> kept, the password is in no log and no file, a restart with no internet still commands, the closed service has its own
> message, "O fabricante não entregou a chave deste ar."

### 3. Matter from the Android phone

> Start only with a unit in hand that has the Matter mark, and with the answer of the alliance about an app that is not of a
> member. Add the family `matter` to the package `climate`, with the interface of the first study. First measure, in a separate
> build, what the native library adds to the size of the app, and report it before going on. Connect with the stack inside the
> app, so that it depends on no service. Use Play services only if that fails on real phones, and record why. The keys of the
> home network of units are made on the phone and kept in `SealedFile`; say in the text that a phone that is lost needs the unit
> connected again. Accept only the device types of air conditioner and thermostat. The Wi-Fi password goes to the unit and
> nowhere else. Write the tests first, with the virtual device of the library: a good code, a wrong code, a unit already
> connected to another app, a unit that is not certified (named to the person, who decides), a failure that leaves nothing
> behind.

## Hypotheses

| Hypothesis | Test |
|---|---|
| Both LG models asked about are `RAC_056905_WW` with an LCW-007 | The official list of units; the label of the module |
| The Midea AI Ecomaster sold in Brazil has Matter | The mark on the box; request 1 while it is connected |
| The code of an LG unit holds only its network and serial number | Read one with any reader of codes, offline |
| A Gree unit that never saw the internet keeps its local firmware | Request 1 twice, with a month between |
| A Daikin unit keeps answering after the cloud of the app ends | Cut the internet of a unit already connected |

## Refused

| Idea | Reason |
|---|---|
| A reader of codes now | No code of a maker saves a step; the Matter one is read by the system |
| A Matter bridge over the cloud of LG | It still ends when LG ends the token |
| `python-matter-server` | Archived |
| The unofficial cloud of LG | It blocks the account of the person; some lost the official app too |
| Controlling the unit by wire | It needs a board and opening the unit |

[g-commission]: https://developers.home.google.com/matter/apis/home/commissioning
[g-sample]: https://developers.home.google.com/samples/matter-app
[g-samples]: https://github.com/google-home/sample-apps-for-matter-android
[a-support]: https://developer.apple.com/documentation/mattersupport/adding-matter-support-to-your-ecosystem
[a-onboard]: https://developer.apple.com/documentation/matter/onboarding-a-matter-device
[a-program]: https://developer.apple.com/support/compare-memberships/
[nordic]: https://github.com/nordicsemi/kotlin-nrf-matter/tree/0f3f2620093c3dfd62b5688751190612402b1dbf
[chiptool]: https://github.com/project-chip/connectedhomeip/blob/8f6d27359df5de799ecdf4ff287028dd1c7a59af/docs/platforms/android/android_building.md
[matterble]: https://github.com/srevitch/matterble/tree/d4f7d2c66a9f97c51f159c0f3bc79ba23f23549e
[ha-uncert]: https://github.com/OpenHomeFoundation/roadmap/issues/177
[ha-matter]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/matter.markdown
[chip]: https://github.com/project-chip/connectedhomeip/tree/8f6d27359df5de799ecdf4ff287028dd1c7a59af
[mjs]: https://github.com/project-chip/matter.js/tree/412d04bc1b062ac9b89f498c9a812aea0d119b96
[mjs-cert]: https://github.com/project-chip/matter.js/blob/412d04bc1b062ac9b89f498c9a812aea0d119b96/README.md#a-note-on-certification
[mjs-npm]: https://registry.npmjs.org/@matter/main
[mjs-server]: https://github.com/matter-js/matterjs-server/tree/a1e0685ae97f11099450d2146ec41b2113b64f99
[pms]: https://github.com/matter-js/python-matter-server
[lg-br]: https://www.lg.com/br/ar-condicionado-residencial/dual-inverter-split/s3-q09aa33c/
[lg-csa]: https://csa-iot.org/csa_product/lg-thinq/
[lg-qr]: https://www.lg.com/br/suporte/additional-suporte/lg-thinq/
[lg-pat]: https://thinq.developer.lge.com/en/cloud/docs/thinq-connect/PAT-en/
[lg-list]: https://github.com/anszom/rethink/blob/188822c373ba319789416618ec2be0c0adba0203/docs/supported-appliances.md
[midea-eco]: https://canaltech.com.br/eletro/novo-ar-condicionado-nao-deixa-o-ar-seco-e-economizar-ate-30-de-energia/
[midea-au]: https://mdhome.com.au/wp-content/uploads/2025/05/Smart-Home-Function-Introduction.pdf
[midea-faq]: https://www.midea.com/content/dam/midea-aem/us/air-conditioners/window-air-conditioners/u-shape-all-models/MideaAir%20Smart%20App%20and%20Midea%20U%20WiFi%20FAQs%20(version-A-04-2020).pdf
[midea-lan]: https://github.com/wuwentao/midea_ac_lan/blob/e561fe63c06e1fa82ea00ecba9aa232f3af56628/README.md
[msmart]: https://github.com/mill1000/midea-msmart/blob/e92efc5166d3bdaad43993cf63828a272dd65616/README.md
[breeze]: https://github.com/monikapurpl3/breeze-token/blob/f052091f38493d9b3a2996f7363df77b1b744866/README.md
[ieco]: https://github.com/tuxbox78/midea-ieco/blob/649a07df37c48fc9ca5d1c13e93d4ea618141315/README.md
[catalog]: https://mattercatalog.com/guides/best-matter-air-conditioners-humidifiers-2026
[tcl-matter]: https://mattercatalog.com/product/tcl-5-100-btu-smart-portable-air-conditioner-h5p44w
[hisense-csa]: https://csa-iot.org/csa_product/air-conditioner-147/
[panasonic]: https://mattercatalog.com/product/dcl-e08ae46a03d52ce3
[w-setup]: https://github.com/anszom/rethink/wiki/SetupProtocol
[w-bridge]: https://github.com/anszom/rethink/wiki/Bridge
[lcw7]: https://github.com/anszom/rethink/wiki/LCW-007
[st-qr]: https://github.com/SmartThingsCommunity/st-device-sdk-c/blob/4f713f9a7f4ee3ed9381df4fdf1012aba0a9d027/doc/getting_started.md
[st-auth]: https://developer.smartthings.com/docs/getting-started/authorization-and-permissions
[st-br]: https://community.smartthings.com/t/developer-plan-not-available-in-some-countries-users-have-no-way-to-keep-their-devices-connected/314641
[st-end]: https://matterhome.io/news/smartthings-api-paid-plans-december-cutoff
[gree-app]: https://www.greeac.co.nz/storage/Documents/Gree-Wifi-App-Configuration-1.pdf
[gree-cloud]: https://github.com/cmroche/greeclimate/blob/ad9efaf183b3829ab0dbe0366b2a3fd59bbe1584/docs/CLOUD_ONLY_FIRMWARE.md
[connectlife-qr]: https://partners.gorenje.com/fts/htmlNavodila/903218en.html
[electrolux-qr]: https://institucional.electrolux.com.br/homeplus/ar-condicionado
[tcl-qr]: https://www.tcl.com/br/pt/imprensa/ar-condicionado-tcl-conectado
[elgin-qr]: https://www.reclameaqui.com.br/elgin/aplicativo-para-controle-do-ar-condicionado-nao-funciona_vHVx5LlauGxIWkQU/
[daikin]: https://github.com/daikin-br/ha-custom-integration/blob/ace39a644caa23924f3277c29acfc26606bd9122/README.md
[daikin-manual]: https://www.daikin.com.br/static/website/pdf/20210629%20-%20Manual%20do%20usu%C3%A1rio%20Daikin%20Smart%20AC.PDF
[m-24]: https://www.frigelar.com.br/ar-condicionado-split-inverter-24000-btus-lg-ai-dual-inverter-voice-frio-s3-q24k231c-220v/p/kit12659
[m-09]: https://www.dufrio.com.br/ar-condicionado-split-hi-wall-lg-dual-inverter-voice-9000-btus-quente-e-frio-s4-w09wa51a-220v.html
[m-09b]: https://www.lg.com/br/pecas-e-acessorios-de-ar-condicionado/ebr88543216/
[p185]: https://github.com/anszom/rethink/pull/185
[p199]: https://github.com/anszom/rethink/pull/199
[p216]: https://github.com/anszom/rethink/pull/216
[p274]: https://github.com/anszom/rethink/pull/274
[d61]: https://github.com/anszom/rethink/discussions/61
[i70]: https://github.com/anszom/rethink/issues/70
[i317]: https://github.com/anszom/rethink/issues/317
[i354]: https://github.com/anszom/rethink/issues/354
[i423]: https://github.com/anszom/rethink/issues/423
[ha-167433]: https://github.com/home-assistant/core/issues/167433
[ha-171794]: https://github.com/home-assistant/core/issues/171794
[ha-br]: https://homeassistantbrasil.com.br/t/modelos-de-ar-condicionado-com-integracao-facil-no-home-assistant/8425
[openhab]: https://community.openhab.org/t/contribution-lg-thinq-binding/132444?page=11
[homebridge]: https://github.com/nVuln/homebridge-lg-thinq/issues/111
[esphome]: https://github.com/JanM321/esphome-lg-controller
[i961]: https://github.com/ollo69/ha-smartthinq-sensors/issues/961
[ollo]: https://github.com/ollo69/ha-smartthinq-sensors/blob/4b6228b21f61ff5f0c8032f256100724398bad18/README.md
[ha-lg]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/lg_thinq.markdown
[thinq]: https://github.com/thinq-connect/pythinqconnect/blob/bfeb37f75ae001c231dbcde771e4152b30f82346/README.md
[t24]: https://github.com/thinq-connect/pythinqconnect/issues/24
[muse]: https://github.com/victordib/muse-lg-thinq/blob/829a9a6de64692f11c0b1e81ee8a243ca02f28cf/README.md
[terms]: https://inhomes.ai/platforms/lg-thinq
