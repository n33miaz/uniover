# Robot vacuums from the app

A study, with no product code. A person connects a robot, starts it, pauses it, sends it to the dock, sees its state and shares it
with the home, with nothing bought. It answers which way does that for one robot sold as "KaBuM! Smart" and for any other.

Sources were consulted on 27 December 2026. **[read]** is code or a document that was opened. **[search]** was seen only in the
summary of a search: the stores, ANATEL, Tuya, Reclame Aqui and every forum could not be opened from here, so those claims are weaker.
**[hypothesis]** needs the robot. No robot and no account were used, and no code of a third party was run.

## The answer in short

1. **The Smart 700 and the Smart 900 are Tuya robots.** Public projects list the Tuya product id and the data of [two editions of the
   700](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/kabum_smart700_vacuum.yaml) and of [one 900](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md) [read]. That the robot at hand is one of them is likely, not proven: section 1 says what settles it.
2. **Start, pause, dock, state, battery and errors work by the local network,** with every computer off, from the Android app at home.
3. **The price is one key.** It comes from an account of Tuya, once. No way was found for a person to get it inside UniOver with no
   developer account, unless Tuya gives UniOver an identity of its own. Asking for one costs nothing, and only the owner can do it.
4. **The free plan of the Tuya cloud does not serve a product** used by several homes. It serves one person, for their own robot.
5. **Local is not the same as without the internet, on the 900.** Blocked from it, it obeys but [its state freezes](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/README.md)
   or is refused: after 10 days once, and about 14 hours the next time [read]. Nobody reports that test on a 700.
6. **Build first** a tool that names the robot without any key, then the control by the phone, then the PC as carrier for the others.

## 1. Who makes it

| Robot | Codes | ANATEL | Twin | Tuya product id | Platform, and how sure |
|---|---|---|---|---|---|
| Smart 700, first edition | KBSF003 black, KBSF006 white [search] | [10137-22-14655](https://www.magazineluiza.com.br/robo-aspirador-e-passa-pano-kabum-smart-700-preto-kbsf003/p/abj767dff6/ep/eprb/) [search] | [Liectroux XR500](https://github.com/make-all/tuya-local/issues/944) [search] | [`pu5cpxucdrdrr21a`](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/kabum_smart700_vacuum.yaml) [read] | Tuya. High |
| Smart 700, 2023 edition | The same; the store separates units [from 2 June 2023](https://www.magazineluiza.com.br/robo-aspirador-e-passa-pano-kabum-smart-700-preto-kbsf003/p/abj767dff6/ep/eprb/) [search] | The same page | [Zedar R600](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/kabum_smart700_v2023_vaccum.yaml), in the same profile [read] | [`kljjvealoaepeysi`](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/kabum_smart700_v2023_vaccum.yaml) [read] | Tuya. High |
| Smart 900 | KBSF009 and 011 (127 V), 010 and 012 (220 V) [search] | [18946-22-06326](https://img-tweety.mlcdn.com.br/7908222410535/manual/56aad97512517332e350848c9e2240ed.pdf), "incorporates a product" with it [search] | Liectroux G7, by [an owner](https://forum.adrenaline.com.br/threads/aspirador-robo-opiniao-dicas-kabum-smart-900-liectroux-g7.714142/) [search] and by [the same numbering](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/liectroux_g7_vacuum.yaml) of its data [read] | [`7vx4ulan46paequq`](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md), named "Lds Robot" [read] | Tuya. High |
| Smart 600 | Not found | Not found | Not found | Not found | Unknown. No page was found for this name |
| K800 | KSAR800PT, laser, a dock that only charges [search] | Not found | Not found | Not found | Unknown |
| K800 Pro | KSAR81010PT [search] | A shop lists 20572617123, one digit short [search] | Not found | Not found | Unknown |
| K1000, K1100, K4000 | KSAR1000PT, KSAR110010PT, KSAR400010PT [search] | Not found | Not found | Not found | Unknown. [One comment](https://gatocheck.com.br/robo-aspirador-kabum-smart-k1000-e-bom/) says the K1000 pairs with Tuya [search] |

- **Maker and radio module: not found.** The register of ANATEL could not be opened. The last five digits of a number name the maker or
  the applicant. Another certificate with the same ending as the 900, [16634-20-06326](https://fccid.io/ANATEL/16634-20-06326?lang=pt-BR), is of a Wi-Fi module of Shenzhen
  Bilian [search], so the module of the 900 may be from there [hypothesis].
- **The app** is [`com.kabum.smart`](https://play.google.com/store/apps/details?id=com.kabum.smart), published by the brand itself, KABUM S.A. [search]. Owners report that the same robot pairs with
  Tuya Smart and Smart Life ([700](https://forum.adrenaline.com.br/threads/problemas-de-conexao-com-o-robo-aspirador-kabum-smart-500-e-700.703527/), [900](https://www.reclameaqui.com.br/kabum/smart-900-sem-conexao-no-app_RmNmRqZle9anFEt3/)) [search]. That fits an app made on the Tuya platform. A text on the page of the
  store says that the robot stopped being recognized after an update [search]; who wrote it, and about which model, was not seen.
- **Manuals:** [the 900](https://img-tweety.mlcdn.com.br/7908222410535/manual/56aad97512517332e350848c9e2240ed.pdf) and [the 700](https://pt.scribd.com/document/692763599/155321-155444-Robo-Aspirador-de-Po-KaBuM-Smart-700-Preto-KBSF003), seen only by search. No page says how many buttons each one has.
- **No evidence** of 3irobotix, Ecovacs, Dreame, Midea or Proscenic was found for the 700 or the 900.

**Which one is at hand.** A round black robot with a turret fits the 700, the 900 and the K800. The 900 is sold with a "2 in 1" dock
that takes a dust bag, and the 700 and the K800 with one that only charges. A small dock therefore points to a 700, or to a K800 if it is
recent. Medium certainty at best.

| Look at | It settles |
|---|---|
| Label under the robot: model code (`KBSF...` or `KSAR...`) | Which row of the table. The best single fact |
| Label: ANATEL number and the maker | The certificate, and with it the maker and the module |
| Label: voltage | 127 V or 220 V alone points to a 900; both, to a 700 |
| App, page of the robot, menu of information of the device | The id, the address on the network and the firmware, if the app follows the one of Tuya [hypothesis] |
| Date of purchase | Before or after June 2023: which edition of the 700 |
| Request 1 below, with no key | The version of the protocol, and the product id if the first hypothesis holds |

## 2. The local network

| Step | What is known |
|---|---|
| Discovery | The robot announces itself by UDP on [6666 (3.1) and 6667 (3.3, encrypted)](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/tinytuya/core/const.py); the newer ones answer a question [sent to 7000](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/tinytuya/scanner.py) [read]. The message has the id, the address, the version and a `productKey`. No key of the person is needed to read it |
| Connection | TCP 6668, encrypted with the key of the device ("local key", 16 characters) [read] |
| Versions | 3.1 to 3.5. Up to 3.3 the key is used directly; 3.4 and 3.5 agree on a key for each connection, and [3.5 uses AES-GCM](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md) [read]. The 900 tested speaks [3.3](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md) [read]. The version of the 700 is written nowhere |
| Changing key | [Pairing again changes it](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md). A second person who pairs the robot breaks the first one [read] |
| What ended with an update | Nothing was found for these robots. On others: a device went [from 3.4 to 3.5](https://github.com/xZetsubou/hass-localtuya/issues/931) and needed the new version set, and one of 3.4 [refused every connection](https://github.com/make-all/tuya-local/issues/5736) until it was turned off [search]. The version is read at each discovery, never fixed |
| Connections at once | The 900 [accepts more than one](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md) [read]. Other devices [drop a second one](https://github.com/make-all/tuya-local/discussions/4000) while the app of the maker is open [search] |

To list the devices of the network, from `apps/agent`: `uv run python tools/probe_tuya.py` (`--help` tells the options).
It also names eWeLink devices, so each line starts with the platform.

How a person gets the key:

| Way | Developer account | State |
|---|---|---|
| A free project of their own at Tuya, linked by QR code to Tuya Smart or Smart Life | Yes, once | Works. The usual tool is [the wizard of `tinytuya`](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md); the same few calls can be made by us, with no terminal |
| QR code with the identity of Home Assistant, as [`tuya-local`](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/cloud.py) does | No | Works inside Home Assistant. That identity is not ours: refused |
| QR code with an identity of UniOver | No | The best for the person. It depends on Tuya: section 3 |

**The app of the brand is not enough.** The developer portal reaches devices only [through Tuya Smart or Smart Life](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/DEVICE_DETAILS.md) [read]. The
robot has to be paired again there, and leaves the app of the brand. One owner says that [the maps were still there](https://forum.adrenaline.com.br/threads/problemas-de-conexao-com-o-robo-aspirador-kabum-smart-500-e-700.703527/) after removing
and adding a robot [search]; plan for them to be lost.

What each robot does locally (numbers are the data points; [700](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/kabum_smart700_vacuum.yaml), [700 of 2023](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/custom_components/tuya_local/devices/kabum_smart700_v2023_vaccum.yaml), [900](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md), all [read]):

| Function | 700 | 700 of 2023 | 900 |
|---|---|---|---|
| Start, pause | 2, 101 | 1, 2 | 101, 102 |
| Dock | 3 = `chargego` | 3, or 4 = `chargego` | 103 |
| State | 5 | 5 | 105 |
| Battery | 6 | 8 | 106 |
| Locate | 13 | 11 | Not on the robot tested. The G7 has it at 112 |
| Suction | 14 | 9 | 109; read, writing not tried |
| Water | 102 | 10 | 110; read, writing not tried |
| Errors | 18 | 28 | 122, codes not decoded |
| Time and area | 17, 16 | 6, 7 | 107, 108 |
| Consumables | Not in the profile | 17 to 24, with reset | 119, 120, 121 |
| Rooms, by number | 105, format not published | 15; [a tutorial](https://homeassistantbrasil.com.br/t/limpeza-por-area-no-robo-aspirador-kabum-smart-700/11016) replays recorded commands [search] | 127, format published |
| Live path | 106 | 14 | 123 |

**Only in the cloud:** the names of the rooms, which [never travel on the network](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md), and the drawing of the map, which the 900 sends
as a file [read]. The schedule has a data point (32) in the 700 of 2023, left out of its profile, and none known in the others.

**The three do not share numbers,** so a profile goes by product id. A robot with an unknown id is shown as "not known yet", and receives
no command: number 2 starts the first 700 and pauses the 2023 one.

## 3. The official cloud

The pages of Tuya could not be opened. Everything here is [search] unless marked, and has to be read by a person before it decides anything.

| Question | Answer |
|---|---|
| Kind of account | A developer account with a cloud project. It is linked to the account of the app by QR code |
| Free plan | "Trial Edition" of IoT Core: [about 26,000 calls and 68,000 messages a month](https://developer.tuya.com/en/docs/iot/membership-service?id=K9m8k45jwvg9j); [1 data center, 50 devices, 10 of them controllable](https://www.tuya.com/vas/commodity/IOT_CORE_V2) |
| What that allows | About 36 calls an hour. One robot read every 5 minutes takes 8,640 a month |
| How long | [One month](https://support.tuya.com/en/help/_detail/Kf4xa2nbp7fp0), then an extension on request, of [1, 3 or 6 months](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md) [read]. Sources disagree on the wait: minutes, or up to two working days |
| When it ends | Keys can no longer be fetched and the cloud stops answering. [A key already saved goes on working](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md) on the local network [read] |
| Several homes | [For individual developers or debugging only](https://developer.tuya.com/en/docs/iot/membership-service?id=K9m8k45jwvg9j). A product needs a paid plan. Its price was not looked for, because the goal excludes it |
| Data center for Brazil | Usually Western America. [Two](https://github.com/tuya/tuya-home-assistant/wiki/Countries-Regions-and-Tuya-Data-Center) [tables](https://github.com/tuya/tuya-home-assistant/wiki/Correspondence-table-of-regions-and-data-centers) of the wiki of Tuya disagree, and one says Central Europe, so the region is asked, not assumed |
| Terms | Not read |

**Linking by a screen of the maker.** Two exist, and both start with something that UniOver does not have:

- **OAuth.** Tuya has [a sign-in page](https://developer.tuya.com/en/docs/iot/authorization-code-page-usage?id=Kdkyz44dz6a7r) where the person allows a project to use their devices, by QR code or password, for Tuya Smart and
  Smart Life. The person needs no developer account; the project is ours, so the limits of the free plan above fall on all homes together.
- **Device sharing by QR code**, what Home Assistant uses. The person types [a "User Code" from the app and scans a code](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/tuya.markdown) [read]. The
  answer brings homes, devices, state, commands **and the [local key](https://github.com/tuya/tuya-device-sharing-sdk/blob/170cfd9ee7aefb48c14e27d9ee4a45c6bc6b15c4/tuya_sharing/device.py)** [read]. The identity has to be [issued by Tuya](https://github.com/tharunpkarun/homebridge-tuya-ultimate), and
  none is offered for others in general [search]. The one of Home Assistant can be read in its code. It belongs to them, so it is refused here.

**A limit of that second way:** for the 900, the cloud sends the state as numbers without a name, and the library [throws them away](https://github.com/gabrieldutra/ha-tuya-robot-vacuum/blob/f6d5c58dc02c9c5678165fc1d4263870c2af3017/README.md)
[read]. Home Assistant shows "Unknown". The 700 of 2023 appears as [charging while it cleans](https://github.com/home-assistant/core/issues/178209) [search].

## 4. Open libraries

The license here is proprietary. MIT and Apache-2.0 let the code be used with its notice. From GPL we only learn facts.

| Project | License | Last release | Language | Open problem that matters | Robots proven | Use |
|---|---|---|---|---|---|---|
| [`tinytuya`](https://github.com/jasonacox/tinytuya/tree/ff54fa9d323e215522e6711dce52cc1aedd85c15) | MIT | 1.22.0, 14 Dec 2026 | Python | Failed attempts with a wrong key [can lock a device](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/RELEASE.md) until it is turned off | The 900, through the project below | **Yes**: dependency of the agent, reference for the phone |
| [`tuya-local`](https://github.com/make-all/tuya-local/tree/c7c6c4a325b553390f1c20672b99c6d0833eee1d) | MIT | 2026.12.0, 20 Dec 2026 | Python, YAML | The 700 [does not start from the dock](https://github.com/make-all/tuya-local/issues/5211) by one button [search] | 500, 700, 700 of 2023, G7, XR500 T3 | **Yes**: the profiles |
| [`ha-tuya-room-vacuum`](https://github.com/rascalhia/ha-tuya-room-vacuum/tree/2324d87cad0dba170bff8b0e33c166b6b1063a56) | MIT | 0.6.2, 27 Dec 2026 | Python | State freezes without the internet | 900 only | **Yes**: rooms, path and map of the 900 |
| [`ha-tuya-robot-vacuum`](https://github.com/gabrieldutra/ha-tuya-robot-vacuum/tree/f6d5c58dc02c9c5678165fc1d4263870c2af3017) | Apache-2.0 | No release; last change 9 Oct 2026 | Python | Lives inside Home Assistant | 900 | Yes: the words of the state |
| [`localtuya`](https://github.com/rospogrigio/localtuya/tree/59c95cd06c2696afc98f6bc52d5fa060f3c517da) | GPL-3.0 | 5.2.5, 29 Jan 2026 | Python | [Keys no longer given](https://github.com/rospogrigio/localtuya/issues/1456) to some accounts [search] | One of the brand, in the forum of section 5; drops when the robot sleeps [search] | Learn only |
| [`tuya` of Home Assistant](https://github.com/home-assistant/core/tree/cb8a564a862c8c34ee1cf53cd7c8a8bb58023a66/homeassistant/components/tuya) | Apache-2.0 | 2026.12.3 | Python | The two of section 3 | Hoover E20 and V20 in its tests | Yes, but not its identity |
| [Device sharing SDK](https://github.com/tuya/tuya-device-sharing-sdk/tree/170cfd9ee7aefb48c14e27d9ee4a45c6bc6b15c4) | MIT | 0.2.15, 20 Aug 2026 | Python | Drops unnamed data points | - | Yes, with an identity of ours |
| [`Valetudo`](https://github.com/Hypfer/Valetudo/tree/9769b5dcdbc633c6cf452a5e8ad75be845a0cdbc) | Apache-2.0 | 2026.12.0, 15 Dec 2026 | JavaScript | Replaces the software of the robot | None of Tuya in [its list](https://github.com/Hypfer/Valetudo/blob/9769b5dcdbc633c6cf452a5e8ad75be845a0cdbc/docs/pages/general/supported-robots.md): Xiaomi, Dreame, Roborock, Viomi and others | No: it can break the robot |
| [`python-miio`](https://github.com/rytilahti/python-miio/tree/9a00e0888ef85f8d8d84888cabd9e46d1b0a18df) | GPL-3.0 | 0.5.12, 18 Jul 2022; code changed in 2026 | Python | No release in four years | Xiaomi, Roborock, Dreame, Viomi | Learn only |
| [`python-roborock`](https://pypi.org/project/python-roborock/7.41.0/) | Apache-2.0 | 7.41.0, 13 Dec 2026 | Python | Not checked | Roborock | Yes, later |
| [Xiaomi Home](https://github.com/XiaoMi/ha_xiaomi_home/tree/75b3acb6325a3a8d295688b13904737d6738a6a5) | Own license | Last change 28 Sep 2026 | Python | The license [forbids using it for apps](https://github.com/XiaoMi/ha_xiaomi_home/blob/75b3acb6325a3a8d295688b13904737d6738a6a5/LICENSE.md) | Xiaomi | No |

## 5. What people proved

All [search], except the projects of section 4.

| Where | Model | What is said |
|---|---|---|
| Home Assistant, Brazilian forum | 900 | [Rooms by the local network](https://homeassistantbrasil.com.br/t/kabum-smart-900-limpeza-por-comodos-e-100-local/14172), the project of section 4. [Another topic](https://homeassistantbrasil.com.br/t/robo-aspirador-kabum-smart-900/11904) is about the same robot. The official integration is said to offer almost nothing |
| Same | 700 of 2023 | [Cleaning by room](https://homeassistantbrasil.com.br/t/limpeza-por-area-no-robo-aspirador-kabum-smart-700/11016) with `tinytuya` and a key from a developer project |
| Same | "Smart", model not clear | [Long topic](https://homeassistantbrasil.com.br/t/aspirador-smart-kabum-tuya-v2-ajustes-na-integracao-para-funcionamento-completo-no-ha-update-tuya-v2-v1-6-0/4022) on the older official integration, ended in 2021 |
| GitHub | 700 | [Request 944](https://github.com/make-all/tuya-local/issues/944): "the same Liectroux XR500", done in August 2023 |
| Adrenaline | 500 and 700 | [A topic of twenty pages](https://forum.adrenaline.com.br/threads/problemas-de-conexao-com-o-robo-aspirador-kabum-smart-500-e-700.703527/) on failures to connect. It works in the three apps; one owner saw Tuya use servers in China, and slowly. One carrier blocked an address the robot asks for, and changing the DNS solved it |
| Clube do Hardware | 700 | [Firmware of another brand](https://www.clubedohardware.com.br/forums/topic/1668916-aspirador-rob%C3%B4-kabum-smart-700-parou-do-nada/) installed: the buttons and the app answer wrongly since then |
| Reclame Aqui | 700, 900 | [The app of the brand does not connect and the one of Tuya does](https://www.reclameaqui.com.br/kabum/smart-900-sem-conexao-no-app_RmNmRqZle9anFEt3/). In January 2026 the map of a 900 [did not load](https://www.reclameaqui.com.br/kabum/robo-aspirador-kabum-smart-900-com-problemas-de-mapeamento_FnsGE6q2jNZtSyXz/) in either: the maker said its map server had failed |
| Shop comments | 700 | [Tuya did what the other app did not](https://www.pelando.com.br/d/app-robo-aspirador-kabum-smart-700-c-mapeamento-3d-039b) |
| Reddit, 4PDA, XDA, comments of videos | - | Nobody reports it, in what the search reached |

## 6. A second person of the home

- **At Tuya,** the person is added to the "home" as administrator, common member or a custom role, or [receives one device](https://support.tuya.com/en/help/_detail/Kfct1sdt6dwjk), with no
  choice of permissions. They need an account of the app, and an older manual asks for the same region [search]. Whether the app of the
  brand keeps all of it is not known.
- **At UniOver, one link serves the whole family.** The holder connects once, and the robot is given by "Família"
  ([ADR 0058](../../adr/0058-familia-e-convidados.md)). Nobody else needs Tuya, and pairing again by each person would change the key.
- **Who carries the command decides the rest.** By the phone, each phone would need the key, and a key that left cannot be taken back
  except by pairing again. As in [the study of the air conditioner](air-conditioner-pairing.md#4-sharing), the key stays with the holder
  at first: the agent carries the commands of the others. Giving the key to the phones of the family is a decision of its own.

## 7. What the screen has to show

L: local network. O: own project of the person in the cloud. S: device sharing with an identity of ours. "?" was not proven.

| Function of the app | L | O | S | On our screen |
|---|---|---|---|---|
| Start, pause, dock | Yes | Yes | Yes | Main, always in sight |
| State, battery, error in words | Yes | Yes | 700 partly, 900 no | Main |
| Suction, water | 700 yes, 900 read | ? | 700 ? | Second row |
| Locate | 700 yes, 900 no | ? | ? | Only when the profile has it |
| Rooms | 900 yes; 700 of 2023 by recorded command | ? | ? | Later; the person names each number once |
| Map drawing, walls and forbidden zones | No | [900 yes](https://github.com/rascalhia/ha-tuya-room-vacuum/blob/2324d87cad0dba170bff8b0e33c166b6b1063a56/docs/PROTOCOL.md), to see | No | Later |
| Path and position | Yes | Yes | No | Later, with the map |
| Schedule | No | ? | ? | Stays in the app of the maker |
| Consumables and their reset | 700 of 2023 yes, 900 read | ? | ? | "Mais" |
| Time, area and totals | Yes | Yes | ? | "Mais" |
| Do not disturb, volume, language | 700 yes, 900 ? | ? | ? | Not at first |
| Update of the robot, voice assistants | No | No | No | Stays in the app of the maker |

The description of the unit by a list of `controls`, made for the air conditioner, serves almost as it is: `switch`, `choice` and `info`. One
kind is missing, `action`, for start, dock and locate. The page never draws what the profile does not have.

**Where the PC takes part.** It is on the network of the robot, so it can carry commands from away from home, from an iPhone and from the
people of the family. With it off, only the Android phone of the holder works, at home. Nothing of the robot itself stops: it cleans,
returns and follows its schedule.

## 8. The answer

| Way | Robots | Without the internet | PC off | Who can end it | Cost | Steps for the person | Work for us |
|---|---|---|---|---|---|---|---|
| **Local, by the phone** | Tuya with a known profile | Commands yes; the 900 lost its state after 10 days once, 14 hours another time | Yes, at home | A new firmware | None | Pair in Tuya Smart, free project, key once | Large |
| **Local, by the agent** | The same | No: the command comes through the API | No | The same | None | None after the first | Medium |
| Cloud, own project | Any Tuya | No | Yes | Tuya, or a trial not renewed | None | The same, and a renewal every 1 to 6 months | Medium |
| Cloud, one project of ours | Any Tuya | No | Yes | Tuya | Paid for several homes | One sign-in page | Medium. Refused by cost |
| Device sharing, identity of ours | Any Tuya; the 900 without state | No, but gives the key for the local way | Yes | Tuya | Not known | Type a code, scan a code | Small after the local way |
| Other software in the robot | None of Tuya | Yes | Yes | Nobody | None | Opening the robot | Refused |

**For the robot at hand: local, first by the phone and then by the agent,** with the key fetched once from a project of the holder. It is
the only free way that keeps working when the trial ends, and it covers both the 700 and the 900. If the robot is a K800, start by
request 1: nothing is known about it.

**For any robot: one contract, one family for each platform, Tuya first.** It serves several brands: WAP also uses [an app made on
Tuya](https://www.detalhei.com.br/qual-melhor/robo-aspirador/robo-aspirador-wap-w1000/avaliacao/avaliacao-wap-robot-w1000-15412) [search]. The robots most sold in 2026 by the [lists found](https://www.mercadolivre.com.br/blog/mais-vendidos/aspiradores-robo) [search] are the WAP W90, which has no app and stays out, the Xiaomi
S40, whose local control has to be written from the protocol, and the Electrolux ERB10, not checked. Meanwhile the owner asks Tuya for an
identity for device sharing: it removes the developer project from the steps.

| # | Request | Needs first | Size | Risk | How to undo | How to prove |
|---|---|---|---|---|---|---|
| 1 | Name the robot without a key | Nothing. It may replace the label: see the first hypothesis | Small | Low: it asks once and listens | Delete the tool | The robot appears with one of the ids of section 1 |
| 2 | Control a Tuya robot by the phone | The product id, by the label or by request 1; the key | Large | A profile of another robot: no profile, no command | The plugin stops offering the family | Every computer off: start, pause, dock, battery |
| 3 | Carry it by the agent, for the family | Request 2, and the module of the API | Medium | The key on a second machine | Turn the family off in the agent | A second account, away from home |

### 1. Name the robot without a key

> Write `apps/agent/tools/probe_tuya.py`, run by hand, outside the agent and its installer, beside `probe_lg_setup.py`. For 20 seconds it
> listens on UDP 6666, 6667 and 7000, and asks once by broadcast on 7000. It prints the version, the `productKey` and the last four
> characters of the id of each device, and "known: Smart 700" when it matches section 1. It opens no TCP connection. Write from
> `tinytuya` (MIT), with its notice, and no new dependency. Tests first, with recorded messages made up for them: each version, a broken
> message ignored, an address outside the home network refused. Then write here the id, the version and whether `productKey` is the product id.

### 2. Control a Tuya robot by the phone

> In the Android app, add the package `vacuum` with the shape of `climate`: search, connect, prove, identity, read, command, forget. The
> family `tuya` speaks 3.3 first, and 3.4 and 3.5 if request 1 shows them. The profiles are data, by product id, from `tuya-local` for
> the 700 and `ha-tuya-room-vacuum` for the 900 (both MIT), with their notices. The holder types the access of their project; the app fetches the key, keeps it in the vault and forgets the access. A
> command goes once: with no answer it is "uncertain" and is never repeated. A refused key stops at the first attempt. Tests first, with
> a false robot: the three profiles, an unknown id receives nothing, a wrong key, a late answer, a key that changed.
>
> With the robot: every computer off, compare each state with the app of the maker. Then cut the internet for one hour, and for a day.

The page is `/aspirador` (`apps/web/src/app/modules/vacuum`). It exists only in an Android app that has the plugin `UniOverVacuum`, and
talks to nothing else: no API, no permission of its own and no state on the server. The main keys, the state and the battery are always
in sight; suction and water are below them; locate, time and area are in "Mais". It draws only the `controls` that the robot has. The
way to connect is the search, the three steps of the project, or the key for who has it. The secret and the key are only in their field,
which is emptied at each try. The page reads the robot when it opens, when it comes back to the front and in the answer of each command.

### 3. Carry it by the agent, for the family

> Give the API the module `Vacuum`, off by default, with the owner, the `controls` and `IShareableThings`, and the agent the messages
> `vacuum.*` and a port with the same operations. `tinytuya` may be the dependency. The key goes from the phone of the holder to the
> vault of the PC and is in no answer and no log of the API. Tests first: a member commands and never sees the key, a removed one gets
> 404, and with the PC off the answer says so at once.

## Hypotheses and what is refused

| Hypothesis | Test |
|---|---|
| `productKey` in the announcement is the product id of the profiles | Request 1 |
| The 700 keeps telling its state without the internet | Request 2, one day |
| The map survives pairing again in Tuya Smart | Look before and after; note the rooms first |

Refused: the identity of Home Assistant; the password of Tuya typed in UniOver; firmware of a twin brand, which spoiled a 700; blocking
the internet of the robot; one free project for all homes.
