# Dehumidifiers from the app

A study, with no product code. The goal: a person connects a dehumidifier in the app, turns it on and off, sees its state and shares it
with the home. Nothing is bought. It answers for one tall black unit of the brand YESOP, and for the units most sold in Brazil.

Sources were consulted on 27 December 2026. **[read]** comes from a page or code that was opened, or from this repository. **[search]**
was seen only as the result of a search: shops, makers, manuals and forums could not be opened from here, so those claims are weaker.
**[hypothesis]** needs a real unit. No real unit was used. The [ADRs](../../adr/README.md) win over this document if they differ.

## The answer in short

1. **The unit is not identified.** No page found shows a panel with TEMP, DEHU and PURI. Two groups fit in part: small units of 70 to
   90 W, probably Peltier, and compressor units of 10 to 25 L a day. The label at the back decides.
2. **Nobody says if it comes back on by itself.** A test without tools answers it. If it waits for a touch, no relay can turn it on.
3. **The relay: no for a compressor.** For a Peltier unit, only if it comes back by itself, wired by an electrician.
4. **A relay knows that there is power, not that the unit is drying.** The screen must say only that.
5. **Tuya is the platform to build first.** One local connector serves the relay (if it is Tuya), dehumidifiers with Wi-Fi, lamps and
   the [robot vacuums](robot-vacuum.md). The key of each thing comes once from the account of the person.
6. **No official cloud found is free for a published app.** Tuya forbids commercial use of the trial; eWeLink charges for it, and
   gives a free developer only its own brands.

## 1. Which unit it is

| Candidate | Power, tank | Cooling | Remote | For the panel described | Against it |
|---|---|---|---|---|---|
| [2200 ml, "2500ML-609"](https://yesop.com.br/produto/desumidificador-de-ar-2200ml-127v-220v/) [search] | 90 W, 2.2 L | Text says ["compressor"](https://yesop.com.br/produto/desumidificador-de-ar-2200ml-127v-220v/); see below | Not found in its pages | Best match of functions: [black units of 2.2 L](https://mojaoprema.si/en/izdelek/2v1-razvlazevalec-in-cistilec-zraka-absorber-vlage-22l/) with temperature on the display are sold as dehumidifier **and purifier** | The YESOP pages found are of a white one |
| [2000 ml, Y-604A](https://www.amazon.com.br/Desumidificador-Ambiente-Antimofo-Desumidificadores-2000ml/dp/B0DSPPP5MB) [search] | 70 W, 2 L | One review says [Peltier](https://analisamelhor.com.br/revisao-desumidificador-de-ar-yesop-2000ml/), the shop says compressor | [Yes](https://www.mercadolivre.com.br/desumidificador-ambiente-antimofo-desumidificador-de-ar-desumidificadores-eletrico-2000ml-operaco-controle-remota-cor-preto-yesop/p/MLB42305391) | Sold [in black](https://www.mercadolivre.com.br/desumidificador-ambiente-antimofo-desumidificador-de-ar-desumidificadores-eletrico-2000ml-operaco-controle-remota-cor-preto-yesop/p/MLB42305391) | No purifier in any page |
| [Y-540](https://midiapaulistana.com.br/desumidificador-de-ar-antimofo-yesop-y-540-controle-digital-eficiente-para-ambientes-ate-25m%C2%B2/) [search] | 70 W (one page says 25 W), 2 L | Not proven | Yes | [Black and white](https://www.mercadolivre.com.br/yesop-desumidificador-ambiente-antimofo-desumidificadores-eletrico-desumidificador-de-ar-2000ml-127220v/p/MLB41989885) versions | One review says it has no purifier |
| [20 L a day](https://www.amazon.com.br/YESOP-Desumidificador-Compressor-Industrial-Purifica%C3%A7%C3%A3o/dp/B0FMJTH4ZT) [search]; also 10 and 25 L | 185, 240, 330 or 430 W by the shop; 4 L | Compressor, [R134a](https://shopee.com.br/Desumidificador-De-Ar-Industrial-20L-Dia-Yesop-Compressor-Antimofo-Painel-Touch-Digital-Silencioso-Grande-Capacidade-i.464586953.47559004885) | Not found | Black, and the title has "função de purificação" | No display of temperature found |
| [Air 800 ml](https://casaquefunciona.com/melhor-desumidificador/) [search] | Power not found, 0.8 L | [Peltier](https://casaquefunciona.com/melhor-desumidificador/) | Not found | - | Small, not a tall panel |

- **The small ones are probably Peltier: medium certainty.** 700 ml a day with 90 W is 0.3 L per kWh; 20 L with 240 W is 3.5. Ten times
  less water for the same energy is what a thermoelectric cell does, and a [2.2 L, 90 W unit of another brand](https://beepzoo.com/products/2-2l-90w-mini-dehumidifier-air-purifier-dryer-moisture-absorber-machine-portable) is sold as
  Peltier, with a remote and an air purification mode [search]. The word "compressor" in their shop texts is taken as an error.
- **DEHU and PURI: medium.** By the words, drying and purifying. What PURI does was not found: a filter, light, ions or only the fan.
- **Timer and full tank: high for the group.** The [2 L](https://www.amazon.com.br/Desumidificador-Ambiente-Antimofo-Desumidificadores-2000ml/dp/B0DSPPP5MB) and the [2.2 L](https://yesop.com.br/produto/desumidificador-de-ar-2200ml-127v-220v/) list a timer and a stop with the tank full [search].
- **Voltage: low.** The small ones are sold as 127/220 V, the compressor ones as 110, 127 or 220 V.
- **Wi-Fi: none found in any YESOP** [search]. An app cannot reach the unit without something between them.
- **ANATEL and Inmetro.** Shops write "Inmetro" with no number, and the lists could not be opened. A unit without radio needs
  [no ANATEL approval](https://yescert.com.br/blog/inmetro/inmetro-vs-anatel-quando-produto-precisa-dos-dois/) [search]. An ANATEL number on the unit would mean that it has a radio after all.
- **The same unit under other brands:** [2.2 L in black](https://mojaoprema.si/en/izdelek/2v1-razvlazevalec-in-cistilec-zraka-absorber-vlage-22l/) and [90 W with remote](https://beepzoo.com/products/2-2l-90w-mini-dehumidifier-air-purifier-dryer-moisture-absorber-machine-portable) [search]. Same size and functions; that
  they come from the same factory is a [hypothesis].

**What the label settles**

| Read on the label | It says |
|---|---|
| Model | The row of the table, and which manual to look for |
| A gas (R134a, R290, R600a) with its weight, or "compressor" | Compressor. With neither, and "DC 12 V" or "24 V" on a separate supply: Peltier |
| Power and current (W, A) | Up to 100 W: the small group. From 185 W: compressor |
| Voltage | If it takes the voltage of the home without a switch |
| ANATEL number, FCC ID or a Wi-Fi mark | A radio, and its maker |

Also: a receiver window or a remote in the box, and a hum with a click a few seconds after the start, which points to a compressor.

## 2. Does it come back on by itself

| Unit | After the power returns |
|---|---|
| Every YESOP | **Not found**, in any shop, review or manual |
| Relaxmedic RM-DA1212A | Comes back on, by the [answer of a shop](https://www.leroymerlin.com.br/desumidificador-de-ar-compressor-smart-wi-fi-127v-relaxmedic_1571069711) [search] |
| Thermomatic | Depends on the model: the [Plus 150](https://loja.thermomatic.com.br/desumidificador-de-ar/combo-desumidificador-desidrat-plus-150-220v-desidrat-mini-bivolt) comes back; the [Plus 1000](https://www.thermomatic.com.br/frontend/uploads/files/catalogo/desumidificadores-linha-professional/manual-plus-1000-pt-30_07_26.pdf) has to be turned on again [search] |
| Midea MDP, a model of another market | Comes back with its last settings, and holds the compressor [3 minutes](https://images.thdstatic.com/catalog/pdfImages/58/582f158c-3a1f-4ea5-a7ee-b9cf642e9cf7.pdf) [search] |

**The test, one minute without tools**

1. Empty the tank, turn the unit on in DEHU and wait 10 seconds. Write down the icons that are lit.
2. Pull the plug. If the label says compressor, or was not read yet, wait 5 minutes; if it is Peltier, 10 seconds.
3. Put the plug back, **touch nothing** and look for one minute.
4. The same icons and air coming out: it comes back. Only a light or a beep: it waits for a touch, and **no relay will turn it on**.
5. Repeat in PURI and once with the timer set: a unit may return in another mode or forget the timer.

**What is bad for the unit**

- **A compressor needs a pause.** Manuals ask for [3 minutes after a cut, and one for 10 after a stop](https://www.electriq.co.uk/files/pdf/CD12PW%20R290%2020211224.pdf) [search]. An early start
  pushes against pressure and heats the motor. The app would have to hold the relay open for at least 5 minutes, also after an outage.
- **A cut in the middle of a cycle** leaves water or ice on the coil and stops the defrost and the fan. A stop at the panel is better.
- **The fan after a stop.** In a Peltier unit the fan cools the hot side, and a cut stops both at once. No source says that this harms
  one of these units. If the fan goes on after a stop at the panel, the maker wanted that time and the relay takes it away [hypothesis].
- **It restarts with nobody there.** After any cut the unit runs with no one looking at the tank or the hose.

## 3. The relay that exists

| Family that matches the drawing | App in the manual | Where the brand shows |
|---|---|---|
| Clone of the Sonoff Basic | [eWeLink](https://shop.switnex.com/guides/switnex-1-channel-smart-wifi-switch-user-manual/) [search] | The app shows the model, such as `BASICR2`, `Basic` or `CK-BL602-...`, [the names of the list](https://github.com/AlexxIT/SonoffLAN/blob/5f376c25c89fcd7cd198d2e4b6fb5bb4a24a2a6c/DEVICES.md) [read] |
| Tuya module | [Smart Life or Tuya Smart](https://manuals.plus/tuya/wifi-smart-switch-timed-controller-wireless-remote-switch-manual) [search] | The device information in the app shows the "Virtual ID" [hypothesis] |

No page found shows this yellow box, so the product is **not identified**. "Works with Alexa" is on both families. The person looks
for the name of the app in the manual, or beside its QR code. Without the manual: try each app; only one of them finds the relay.

**The limit**

- The [Basic R4](https://help.sonoff.tech/docs/basicr4) is for 10 A of **resistive** load; its maker warns about motors and asks for a 10 A breaker before it [search].
  "10 A / 2200 W" on a clone is the same kind of number, printed by who sells it.
- No limit for a motor was found for a relay of this shape. Another model of the same maker allows [1 A for a motor](https://manuals.plus/m/eb0bcf43d604a1fbb40980f9dc0323d90321abae621317891fc2bf7f04b6fbd7.pdf) [search].
  A compressor takes several times its current at the start, and that is what welds the contacts. A welded contact stays on.

| Candidate | Current at 127 V | Is this relay safe? |
|---|---|---|
| Peltier, 70 to 90 W | 0.6 to 0.7 A | **Conditional yes:** only if it comes back by itself, with the installation below |
| Compressor, 185 to 430 W | 1.5 to 3.4 A, much more at the start | **No.** A contactor for motors would do it, and it is not in the home |
| Not known yet | - | **No**, until the label is read |

**The installation.** An electrician wires it, with the circuit off: the relay in a closed box with cable clamps, a breaker or fuse of
at most 10 A before it, and the earth going straight to the unit, since a relay with two terminals at each end has none for it. Never
loose on the floor, near the tank or the hose, on an extension, or with the box open. A relay with no ANATEL number should not be used.

**Its state after an outage** is a setting. For a Peltier unit: "last state". For any doubt: "off". Both families have the three choices:
[eWeLink `startup`](https://github.com/CoolKit-Technologies/eWeLink-API/blob/269c470f60223b5d342ddf8a62e979ceaa113134/en/UIIDProtocol.md) [read] and [Tuya `relay_status`](https://developer.tuya.com/en/docs/iot/switch-socket-and-power-strip?id=K9gf7o5prgf7s) [search].

## 4. Control of that relay, with the firmware of the factory

| | eWeLink | Tuya |
|---|---|---|
| Local network | Yes in many models. Found by mDNS, [`_ewelink._tcp`](https://github.com/AlexxIT/SonoffLAN/blob/5f376c25c89fcd7cd198d2e4b6fb5bb4a24a2a6c/custom_components/sonoff/core/ewelink/local.py) [read] | Yes in most. Announces itself by [UDP 6666 and 6667](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/tinytuya/core/const.py) [read] |
| Works without the internet | [Yes, with a saved list; "not always stable"](https://github.com/AlexxIT/SonoffLAN/blob/5f376c25c89fcd7cd198d2e4b6fb5bb4a24a2a6c/README.md) [read] | Yes; many [stop answering after a long time without their server](https://github.com/make-all/tuya-local/blob/c7c6c4a325b553390f1c20672b99c6d0833eee1d/README.md) [read] |
| Key | One for each device, [from the account](https://github.com/AlexxIT/SonoffLAN/blob/5f376c25c89fcd7cd198d2e4b6fb5bb4a24a2a6c/README.md) [read]; in "DIY" models none | `local_key`, one for each device. **[Changes when it is paired again](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md)** [read] |
| How a person gets it | Signing in with the account in a tool. Older units also [give it during the setup](https://github.com/AlexxIT/SonoffLAN/blob/5f376c25c89fcd7cd198d2e4b6fb5bb4a24a2a6c/README.md) [read] | A developer project linked to the app account by QR code, [free for a month and extended by 1, 3 or 6](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md) [read]. A key already saved goes on working |
| Official cloud | OAuth 2.0 with an approved application, [one for each developer](https://github.com/CoolKit-Technologies/eWeLink-API/blob/269c470f60223b5d342ddf8a62e979ceaa113134/en/OAuth2.0.md) [read] | Cloud project, REST and messages |
| Free plan | [50,000 calls a month per region, one-year credential](https://github.com/CoolKit-Technologies/eWeLink-API/blob/269c470f60223b5d342ddf8a62e979ceaa113134/en/OAuth2.0.md) [read]. **Only the maker's own brands**; others [need a letter](https://github.com/CoolKit-Technologies/eWeLink-API/blob/269c470f60223b5d342ddf8a62e979ceaa113134/en/OAuth2.0.md), so a clone may not appear | [26,000 calls a month, 10 controllable devices, 1 month at a time](https://developer.tuya.com/en/docs/iot/membership-service?id=K9m8k45jwvg9j) [search] |
| Terms for an app of several homes | [Commercial use is paid](https://github.com/CoolKit-Technologies/eWeLink-API/blob/269c470f60223b5d342ddf8a62e979ceaa113134/en/Pricing.md), price on request [read] | ["Commercial use is prohibited"](https://developer.tuya.com/en/docs/iot/membership-service?id=K9m8k45jwvg9j) in the trial [search]. The paid plans [go by use](https://images.tuyacn.com/goat/pdf/01KYM552DM60A2RF4324QS7633/Pricing_Tuya%20Developer%20Platform_Tuya%20Developer%20Platform.pdf) [search] |
| States that come back | [`switch`, `startup`, timers, signal](https://github.com/CoolKit-Technologies/eWeLink-API/blob/269c470f60223b5d342ddf8a62e979ceaa113134/en/UIIDProtocol.md) [read] | `switch_1`, a countdown and [`relay_status`](https://developer.tuya.com/en/docs/iot/switch-socket-and-power-strip?id=K9gf7o5prgf7s) [search] |
| Other firmware | Possible in some models; out of this study | Possible in some models; out of this study |

- **The calls run out fast.** One relay read once a minute makes 43,200 calls a month: almost all of the free plan of eWeLink, and more
  than that of Tuya. A state is read when a person opens the screen, or arrives by a message.
- **The sign-in by QR code without a project** works in Home Assistant with the [client id that it was given](https://github.com/home-assistant/core/tree/dev/homeassistant/components/tuya) [read]. Another
  project says that [there is none for others and that it may be blocked](https://github.com/luizbon/ha-tuya-local/pull/1) [read]. Using it here is refused: it is not ours.
- **Neither tells the truth about the unit.** With the relay closed, the unit may be off at the panel or stopped with the tank full. A
  relay that measures power would tell them apart; whether this one does is on its label.

## 5. Open libraries

All facts here were read in the repositories and in PyPI. "Use" is for this repository, whose license is proprietary.

| Project | License | Last release | Language | Problem that matters | Use |
|---|---|---|---|---|---|
| [tinytuya](https://github.com/jasonacox/tinytuya/blob/ff54fa9d323e215522e6711dce52cc1aedd85c15/README.md) | MIT | 1.22.0, 14 Dec 2026 | Python | [Units that stop answering after many connections](https://github.com/jasonacox/tinytuya/issues/581) (open) | Yes, with its notice. It brings `requests` and `colorama` |
| [tuya-local](https://github.com/make-all/tuya-local/tree/c7c6c4a325b553390f1c20672b99c6d0833eee1d) | MIT | 2026.12.0, 20 Dec 2026 | Python, YAML | Tied to Home Assistant; its QR sign-in has the id above | The 84 files of dehumidifiers, with the notice; not the sign-in |
| [localtuya](https://github.com/rospogrigio/localtuya/tree/59c95cd06c2696afc98f6bc52d5fa060f3c517da) | GPL-3.0 | 5.2.5; last change 29 Jan 2026 | Python | 1,420 open issues; [protocol 3.5 asked for](https://github.com/rospogrigio/localtuya/issues/2309) | Learn only |
| [hass-localtuya](https://github.com/xZetsubou/hass-localtuya/tree/91f46771ea234ba1d39f7d1fd49f93fa8deadbe5) | GPL-3.0 | 2026.10.0, 20 Oct 2026 | Python | - | Learn only |
| Home Assistant [`tuya`](https://github.com/home-assistant/core/tree/dev/homeassistant/components/tuya) | Apache-2.0 | With each version | Python | [Error 1108 stops the loading](https://github.com/home-assistant/core/issues/198587) (open) | Yes for its tables: category `cs` is the dehumidifier. Cloud only |
| [Device sharing SDK](https://github.com/tuya/tuya-device-sharing-sdk/tree/170cfd9ee7aefb48c14e27d9ee4a45c6bc6b15c4) | MIT | 0.2.15, 20 Aug 2026 | Python | [Asks to sign in again after hours](https://github.com/tuya/tuya-device-sharing-sdk/issues/75) (open); needs a client id | The license allows it, the id does not |
| [SonoffLAN](https://github.com/AlexxIT/SonoffLAN/blob/5f376c25c89fcd7cd198d2e4b6fb5bb4a24a2a6c/README.md) | MIT | 3.13.3, 4 Nov 2026 | Python | [Local commands time out on the Basic R4](https://github.com/AlexxIT/SonoffLAN/issues/1958) (open) | Its local part, with the notice; not its cloud credential |
| ESPHome [`sonoff_d1`](https://github.com/esphome/esphome/tree/dev/esphome/components/sonoff_d1) | GPL-3.0 (C++), MIT (Python) | With each version | C++, Python | There is no integration `sonoff`: only this one, for a **dimmer**. It needs other firmware | No |
| [midea-local](https://github.com/midea-lan/midea-local/tree/9281cb5327511b07747aa9bab92e5a4cb16b3dea) | MIT | 15.6.0, 13 Dec 2026 | Python 3.12+ | [The key is refused to one unit from Brazil](https://github.com/midea-lan/midea-local/issues/865) (open, a washer) | Yes, with its notice. Type `A1` is the dehumidifier |

MIT and Apache-2.0 let this repository use the code and keep the notice. From GPL-3.0 only the facts of the protocol can be learned.

## 6. Dehumidifiers with their own Wi-Fi sold in Brazil

All from [search], unless it says so.

| Brand and model | Platform | Local control | Official cloud | Functions |
|---|---|---|---|---|
| Relaxmedic [RM-DA1212A](https://www.gruporelaxmedic.com.br/produto/desumidificador-compressor-smart-wi-fi/), 12 L a day | Smart Life (Tuya) | Likely, with the key [hypothesis] | Tuya | Target 40, 60, 80 % or continuous; speed, timer 2, 4, 8 h, lock; tank of 3.2 L that stops it |
| Relaxmedic [Connect Dry](https://relaxmedic.com.br/products/desumidificador-compressor-connect-dry), 15 L | RelaxSmart app; platform not found | Not known | Not found | Target 40 to 85 %, timer |
| Units of [25 L](https://embrar.com.br/products/desumidificador-purificador-ambientes) and [70 L](https://embrar.com.br/products/desumidificador-purificador-ar-70l) without a known brand | Tuya Smart | Likely, with the key [hypothesis] | Tuya | Target, timer, fan |
| Midea [20 L](https://www.amazon.com.br/Midea-Desumidificador-desumidificador-inteligente-temporizador/dp/B0C2Z6T4WY), sold by a marketplace | App of the maker; [MSmartHome](https://tradedepot.co.nz/midea-dehumidifier-with-wifi-30l/) in other markets | Yes, type `A1`, with a [key from the account](https://github.com/wuwentao/midea_ac_lan/blob/e561fe63c06e1fa82ea00ecba9aa232f3af56628/README.md) [read] | None open found | [Target, mode, fan, tank level, full tank, humidity](https://github.com/midea-lan/midea-local/blob/9281cb5327511b07747aa9bab92e5a4cb16b3dea/midealocal/devices/a1/__init__.py) [read] |
| Thermomatic [Max 500 Wi-Fi](https://repositorio.thermomatic.com.br/manuais/manual-max-500-wi-fi-PT-07.08.26.pdf) | App named in the manual; platform not found | Not known | Not found | Humidity, timer |
| Komeco [KDP 250](https://www.casadoseletrodomesticos.com.br/melhor-desumidificador-de-ar), among the most sold | No Wi-Fi found | - | - | Peltier, 36 W, tank of 0.5 L |
| Electrolux, Philco, Elgin, LG, Consul | None found | - | - | - |

"None found" is not "none exists". The most sold ones are small and have no Wi-Fi, so for most homes the answer is a relay or infrared.

## 7. If it has an infrared remote

| In the home already | Sends the code? |
|---|---|
| Android phone with an emitter | **Yes.** [`hasIrEmitter()`](https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/master/core/java/android/hardware/ConsumerIrManager.java) says if it has one [read]. In the same room and pointed at the unit. It needs the code, and a phone emits but does not learn |
| iPhone, or a phone without an emitter | No |
| Air conditioner | No: it only receives |
| TV | Not through its app. The remote of some TVs emits infrared for boxes of known brands; no way was found to give it a code of ours |
| The relay, the PC | No: neither has an emitter |

A remote reaches DEHU, PURI, the timer and the fan, with no electrical risk. But it tells nothing back, and "on" and "off" are often one
code: sent twice, it undoes itself. No table with the codes of this brand was found, and to learn one needs a receiver, which is a purchase.

## 8. What people proved

| Where | This brand | A dehumidifier behind a relay or plug |
|---|---|---|
| Home Assistant forum | Nobody reports it | One person says that [most units return to their last state](https://community.home-assistant.io/t/ha-compatible-dehumidifier/726319); another answers that one mode was lost [search] |
| GitHub | Nobody reports it: absent from the 84 files of `tuya-local` [read] | An [app for a smart outlet](https://github.com/LLWarrenP/ST-Smart-Dehumidifier) demands a unit that restarts by itself and suggests 5 minutes off [read] |
| Brazilian community, Clube do Hardware, Reddit | Nobody found | Nobody found |
| Reviews | A [test](https://midiapaulistana.com.br/desumidificador-de-ar-antimofo-yesop-y-540-controle-digital-eficiente-para-ambientes-ate-25m%C2%B2/) took 600 to 700 ml in 24 h; complaints about the [light at night](https://analisamelhor.com.br/revisao-desumidificador-de-ar-yesop-2000ml/) [search] | Nobody mentions a plug or an outage |
| Video comments | Not readable from here | Not readable from here |

The same forum has a relay sold as 15 A that [failed after three months on a heater](https://community.home-assistant.io/t/sonoff-safety/28636) [search].

## 9. The answer

| Way | Covers | Without internet | PC off | Who can end it | Cost | The person | Work for us | Risk |
|---|---|---|---|---|---|---|---|---|
| Relay, local by the agent | Units that come back by themselves, no compressor | No: the command comes through the API | No | Nobody, until it is paired again | None but the electrician | Label, test, electrician, key once | Medium | Electrical; the state is only power |
| Relay, local by the Android app | The same | Yes, at home, until the relay asks for its server | Yes, at home only | The same | The same | The same | Large | The same; the key is in one phone |
| Relay, official cloud | The same; eWeLink: only its brands | No | Yes, from anywhere | The maker, at each renewal | Free only to try | Account and approval | Medium | Terms do not allow a published app |
| Infrared of the phone | Units with a remote whose code is known | Yes | Yes, in the room | Nobody | None | Point the phone | Medium | No state; few phones have it |
| Own Wi-Fi, Tuya, local | Relaxmedic Smart, units without a brand | By the phone | As the relay | Nobody, until it is paired again | None | Key once | Medium, shared | Each model has its own numbers |
| Own Wi-Fi, Midea, local | Midea | By the phone | As the relay | Midea, for new keys | None | Account once | Medium | [The service of keys may close](https://github.com/wuwentao/midea_ac_lan/blob/e561fe63c06e1fa82ea00ecba9aa232f3af56628/README.md) |

**For the unit above:** read the label and do the test before anything. If it is Peltier and comes back by itself, use the relay by the
local network, wired by an electrician. If it is a compressor or waits for a touch, **do not use the relay**: with a remote and a phone
with an emitter, infrared; without them, nothing that is free controls it, and the app says so.

**For any unit:** prefer its own Wi-Fi by the local network, Tuya first and Midea second. It is the only way that tells humidity, target
and full tank. A relay is the last choice and never for a compressor.

**What is shared.** A Tuya thing is an id, a key, a version and a list of numbered values. The connector knows only that; a table by
category gives the meaning: `kg` and `cz` switch and plug, `cs` dehumidifier, `dj` lamp, `sd` robot vacuum ([list](https://github.com/home-assistant/core/blob/dev/homeassistant/components/tuya/const.py)) [read]. A
vacuum gains start, stop and dock, not the map. eWeLink has another protocol, so it is a second connector behind the same port.
**Sharing** comes from [family.md](family.md): the thing is an item of the module `Climate`, and the key stays with the holder: the agent
carries the commands of the others. The order is that of [robot-vacuum.md](robot-vacuum.md): phone first, then the agent.

### The first three to build

| # | Request | Needed from the label first | Size | Undo |
|---|---|---|---|---|
| 1 | Say which platform the relay is | Of the relay: ANATEL number, amperes, name of the app | Small | Delete the tool |
| 2 | Relay and plug in the shared Tuya connector | Of the unit: gas or not, watts; and the result of the test | Medium | Setting off; the kept key is erased with the thing |
| 3 | A dehumidifier with its own Wi-Fi | Of a unit with Wi-Fi: brand, model, name of the app | Medium | Remove the category from the table |

**1. Say which platform the relay is**

Built: from `apps/agent`, `uv run python tools/probe_tuya.py` names the devices of both platforms, one line each. With `--listen-only`
it asks nothing, and hears only the relays that announce themselves. The proof with a real relay is still to be made.

> Build request 1 of [robot-vacuum.md](robot-vacuum.md), `apps/agent/tools/probe_tuya.py`, and add to it the mDNS service `_ewelink._tcp`,
> with `zeroconf`, which the agent already has. It sends no command and asks for no key. One line per thing: platform, version of the
> protocol, the last four characters of its id. Tests first, with fakes on loopback: one of each platform, a broken announcement ignored,
> the time limit, no whole id in the output. Prove: the relay on a table lamp, on the Wi-Fi of the home. If it is eWeLink, request 2 is
> made for eWeLink, with the local part of `SonoffLAN` (MIT) as reference and the same screens.

**2. Relay and plug in the shared Tuya connector**

> Use the family `tuya` of requests 2 and 3 of [robot-vacuum.md](robot-vacuum.md). If it is not on `develop`, build it here, outside the
> package of any module: search, prove, read, apply, forget, versions 3.3 to 3.5, the key in the vault. The meaning of the numbers is data,
> by category, never code. A command goes once, the state is read back, and an answer that did not come is "Não sei se funcionou". Start with
> `kg` and `cz`: only on and off. The words are "Com energia" and "Sem energia", never "Secando". Before saving, ask "O aparelho tem
> compressor?" and "Ele volta sozinho quando a luz volta?": a compressor, a "no" or a "não sei" ends the setup with the reason. Off by
> default. Tests first, with a fake thing: a wrong key stops at the first attempt and is not kept, key in no log, a key changed by a new
> pairing has its own message, two people at once end in one state. Prove with a lamp for a week, then with the unit, every computer off.
> Then by the agent, with a second account. Risk: a contact stuck closed; the text says to use the plug.

**3. A dehumidifier with its own Wi-Fi**

> Add the category `cs` to the connector and the kind "desumidificador" to `ClimateCatalog.cs`: `power`, target humidity from the limits of
> the unit, mode, fan, timer, humidity now, tank full. What the unit does not tell is not shown. It comes with `IShareableThings`, so it is
> shared by "Família". Take the numbers of known models from the files of `tuya-local`, with the MIT notice. A stop and a start of a
> compressor stay 3 minutes apart also when the unit does it by itself. Tests first: a value out of the limits refused before any
> command, tank full shown and not hidden by "ligado", an unknown model gives only on and off. Prove with one real unit, the internet cut.

## Hypotheses

| Hypothesis | Test |
|---|---|
| The unit is of the small group and Peltier | The label: no gas, up to 100 W |
| It comes back by itself in the same mode | The test of section 2 |
| The relay answers on the local network | Request 1, then a command with the internet cut |
| The relay goes on answering after days without internet | A lamp, the internet blocked for a week |
| The Relaxmedic Smart Wi-Fi gives its key and answers locally | `tinytuya scan` in a home that has one |
