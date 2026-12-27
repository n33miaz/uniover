# Turning a TV on from the phone and the computer

A study, with no product code. It says what works today, what open sources show about each family of TV, and which
improvements to build first. Knowing that a TV is off is a separate subject, handled by its own ADR.

Marks used below: **[measured]** was run here with the test doubles of the agent, **[source]** comes from a page or source
file opened for this study, **[hypothesis]** still needs a real TV and comes with its test.

## Today

1. The wake packet exists on both sides: `adapters/wol.py` (agent) and `tv/core/WakePacket.java` (phone).
2. Phone: `TvSessions.wake(id, power=true)` sends the packet once if the session is closed, tries to open it for 20 s
   (`TvLimits.wakeWaitMs`), then `powerOn()` presses the power key once, only when the TV says it is off.
3. Only Android TV has `powerOn()`. Samsung only opens the session. The Roku of the phone has neither `wake` nor `POWER`.
4. Computer: `core/tv/session_wake.py` sends the packet, waits 25 s and refuses `POWER` for 60 s. Only the `POWER` key
   starts it (`TvSessionManager._send_power`).
5. The app cannot ask for that: the key route refuses `POWER` (`SendKey.cs`), and `tv.wake.v1` only opens the session.
6. So "Ligar a TV" (`tv/ui/apps-unavailable.html`) turns a TV on through the phone, and never through the computer.
7. Settings: `core/tv/wake_settings.py` reads the "Screenless service" of a TCL over ADB, once a day, and only reads.
8. Guidance: `tv/ui/wake-notice.ts` (TCL, through the computer) and one paragraph in `setup-guide.page.html`.
9. Texts: `tv/data/tv-power.ts` says that only the original remote turns the TV on, which is not true for every TV.
10. LG webOS and Fire TV are not families of the app. Infrared and a power-on by HDMI-CEC do not exist in the code.

### Measured without a TV

| Request to the agent | TV off the network | TV on the network, told as off |
|---|---|---|
| `tv.wake.v1` (what the app sends) | 0 packets, 0 keys, `tv_unreachable` | 0 packets, 0 keys, `ok`, and the TV stays off |
| `POWER` key (the app cannot send it) | 1 wake request, 0 keys, 25 s of waiting | 0 packets, 1 key |

One wake request of the agent is 4 datagrams of 102 bytes (two broadcast addresses, ports 9 and 7), all within 1 ms, and no
other during the 25 s. In a /22 network the agent aims at the /24 of the computer (`10.0.4.255`) and not at the real
broadcast (`10.0.7.255`); the limited broadcast (`255.255.255.255`) covers that case. **[measured]**
To repeat it: build `TvSessionManager` with `FakeTvRemote`, `FakeClock`, a `liveness` and a counting `wake_on_lan`, then call
`tv_wake_handler` and `tv_key_handler`; for the datagrams, replace `wol._new_socket`, as `tests/test_wol_send_edges.py` does.

## What the sources say

The support and developer pages of Samsung, LG, Sony, TCL, Roku, Amazon and Google Cast could not be opened from the place
of this study. No statement here rests on them, and the gaps are named.

### When a TV accepts a network wake

"Network up" means that a port of the TV still answers. A packet wakes only a network card that still has power, so without
mains power no family can be woken by the network.

| Family | Network up | Deep standby (no port answers) | Cable or Wi-Fi |
|---|---|---|---|
| Android TV, Google TV | A key by Remote v2: Home Assistant sends `POWER` only when the TV says it is off [1] | Packet, if the maker kept the card on. Philips: up to 10 tries, then its own power command [2] | Not stated for the family. **[hypothesis]** |
| TCL (Android TV) | Same key | The settings are known from one TV (`wake_settings.py`). Obeying the packet in deep standby is a **[hypothesis]** | Unknown. **[hypothesis]** |
| Samsung Tizen | Some TVs ignore the packet here and need another command [3] | Packet, models after 2016 [3] | Wi-Fi works; cable fails with a soundbar on ARC or eARC [3] |
| LG webOS | Packet [24] | Packet, with the TV setting on, even over cable [4] | Cable has fewer problems. Wi-Fi may also need "Always Ready" (2022 on) or "Quickstart+" (up to 2021) [4] |
| Roku TV | `PowerOn` key; with Fast TV Start on, the TV stays reachable when off [5] | The TV says if it has it: `supports-wake-on-wlan` [6]. That it obeys is a **[hypothesis]** | The field speaks of Wi-Fi. Cable is a **[hypothesis]** |
| Fire TV | ADB: `POWER`, then `HOME`, only with the screen off [7] | One series leaves the network for about 50 of every 60 minutes [8] | Not stated |

Three more facts change the design:

- A Samsung may need up to 1 minute after being turned off before it obeys the packet [3].
- On some Samsung TVs, opening the control channel turns the TV on. Home Assistant reads `PowerState` first for this reason [9].
- After a router restart or a power cut, a TV may stay off the network until someone turns it on by hand [4][8].

### The setting of each TV

| Family | Setting and path | Can the app read it? |
|---|---|---|
| TCL | Configurações > Sistema > Energia > Screenless service. Also "Networked standby" (Rede e Internet) and "Quick Start" (Sistema > Energia) | The first, over ADB (done by the computer). The others have no simple reading (`wake_settings.py`) |
| Other Android TVs | Names change with the maker. Shield: Settings > Remotes & accessories > Simplified wake buttons can block the wake [10] | No common key is known |
| Philips (Android) | Not opened | Yes, by its own API: `wake-on-lan` is `Enabled` for each card [2] |
| Samsung | "Wake on LAN must be enabled on the TV" [11]. The exact path was not confirmed by an opened source | No reading was found |
| LG | Recent: All Settings > General > Devices > External Devices > TV On With Mobile > Turn on via Wi-Fi [4]. 2025 on: Settings > Support > IP control settings > Wake on LAN [12] | Yes, once paired: `wolwowlOnOff` in the `network` group [13] |
| Roku TV | Settings > System > Power > Fast TV Start [5]. Control: Settings > System > Advanced > Control by mobile apps > Network access [14] | Support for the wake, yes (`supports-wake-on-wlan`) [6]. Fast TV Start itself: no field was found |
| Fire TV (one series) | Display & Sounds > Power Controls > Voice Commands When TV Screen is Off > On [8] | No reading was found |

These settings keep the network card on and use more power in standby. For Sony, the documentation of one integration says
about 15 W when something keeps asking the TV [15]. The app must say this before it asks for a setting.

### Other ways

| Way | Cost and permission | What it risks | Verdict |
|---|---|---|---|
| Remote v2 `KEYCODE_WAKEUP` (224) | None; the TV is already paired | None: it has no effect on a TV that is awake [16], and Remote v2 has the code [17]. That each TV obeys it is a **[hypothesis]** | Build (5) |
| Remote v2 `POWER` | Exists | It is a toggle: a late press turns the TV off again | Keep as second try |
| `KEYCODE_WAKEUP` over ADB | ADB accepted on the TV | None more than the ADB already accepted; useless with the network down | Not needed: Remote v2 answers in the same states |
| Samsung IP Control `powerOn` | "IP Remote" on, plus another pairing [3] | One more credential and one more port of the TV in use | Later, if tests show that the key fails |
| Roku `PowerOn` | None | None: it is not a toggle | Build (3) |
| Cast session | The Cast library or its protocol | Shows something on the screen; no source could be opened | Refused for now |
| HDMI-CEC by a box the person owns | None; the box is already paired | Changes the input of the TV to the box | Later (11) |
| Infrared of the phone | `TRANSMIT_IR`, a normal permission [18]; `hasIrEmitter()` tells if the phone has one [19] | No answer comes back; one code may turn both on and off **[hypothesis]** | Refused for now |
| Cloud of the maker | An account of the maker linked to the app | Data goes to a third party | Refused |

### How long a TV takes

No published measurement was found. What mature projects wait is the best guide:

| Project | Wait | Packets |
|---|---|---|
| LGTV Companion | 40 s by default, 5 to 100 s allowed [20] | Every 1 s, to the subnet, the limited broadcast and the last address [21] |
| openHAB, Samsung | About 30 s | 10 packets 100 ms apart, again every 10 s [22] |
| openHAB, Philips | 10 tries, each with 1 s to answer | One per try [2] |
| Android, CEC One Touch Play | 20 s | The command again every 3 timeouts [23] |
| UniOver | 25 s computer, 20 s phone | **Once** |

## The behaviour to aim for

**Order of tries**, only after a person asks to turn the TV on:

1. Read the power. On: say so and send nothing.
2. The TV answers and says it is off: send the key that is not a toggle (Android TV `WAKEUP`, Roku `PowerOn`). Samsung has
   only `POWER`, sent once and only after `PowerState` said `standby`.
3. Android TV still says off after 3 s: press `POWER` once. Never a second time.
4. The TV does not answer: send the packet every second, to each known hardware address, for up to 40 s (30 s on
   the phone). Try to open the session meanwhile. When it opens, go back to 1: some TVs bring up only the network.
5. Nothing answered: stop, say it, and show the setting of that family once. Never try again alone.

**Proof that the TV is on.** A port that answers is no proof. What counts:

| Family | On | Not proof |
|---|---|---|
| Android TV | `remote_start` with `started` true [17] | The session opened |
| Samsung | `PowerState` equal to `on` [9] | The channel opened; the picture mode of some models reports `standby` [3] |
| Roku | `power-mode` equal to `PowerOn` | `Ready` and `DisplayOff` are off for the person [5] |
| LG, if added | Its power state; screen off and standby count as off [24] | The connection opened |

**What the app says** (the site is in Portuguese):

| Case | Text |
|---|---|
| Waiting | "Ligando" (exists: `@@tv.notice.starting`) |
| Proved | "TV ligada" |
| Answers and tells no power | "A TV respondeu. Veja se a tela acendeu." |
| No answer, first time | "A TV não respondeu. Ligue pelo controle uma vez e confira este ajuste:" and the path of the family |
| No answer, setting already seen | "A TV não respondeu. Ligue pelo controle." |
| No hardware address known | "Ligue a TV pelo controle uma vez, com o app aberto, para o app aprender a ligá-la." |

**The guide shows once.** It opens after the first try without an answer, has one path for the family, says that standby uses
more power, and has two buttons: "Já ajustei" and "Agora não". Both close it for that TV on that device. It stays reachable
in the setup guide.

## Improvements, by benefit for the person divided by size

Paths are short: `agent` is `apps/agent/src/uniover_agent`, `phone` is `apps/mobile/android/app/src/main/java/br/uniover/app/tv`,
`web` is `apps/web/src/app/modules/tv`, `api` is `apps/api/src/Modules/Tv/UniOver.Modules.Tv`.

| # | Improvement and benefit | Evidence | Files | Size | Risk | Undo | Proof |
|---|---|---|---|---|---|---|---|
| 1 | **"Turn on" through the computer.** The button starts to work without the Android app | Table of the measurements | `contracts/agent`, `agent/core/tv/{session,handlers}.py`, `api/Features/Wake`, `web/data/tv-store.ts` | Medium | Turning on without being asked: a message of its own, never the periodic `wake` | Remove the capability from the agent | Agent tests with fakes; then a real TV |
| 2 | **Repeat the packet while waiting**, up to 40 s. A lost packet or a TV still going off no longer fails | [3][21][22]; one burst **[measured]** | `agent/core/tv/session_wake.py`, `phone/core/{TvSessions,TvLimits}.java` | Small | More broadcast: 4 small packets a second, for 40 s at most | Put the interval above the wait | Count packets with a false clock |
| 3 | **Turn a Roku on from the phone.** Today it cannot | [5][6]; the agent already sends `PowerOn` | `phone/roku/{RokuFamily,RokuLink,RokuInfo}.java` | Small | A player turns on the TV by CEC: expected | Remove `WAKE` from the features | HTTP double: one `PowerOn`, only when off |
| 4 | **True texts and a clear result.** The person learns whether it turned on | `tv-power.ts` | `web/data/{tv-power,tv-notice-texts}.ts` | Small | A longer text in a narrow notice | Revert | Text tests; cut at 320 px |
| 5 | **A wake key that is not a toggle** for Android TV. A late press never turns the TV off | [16][17] | `agent/adapters/tv_remote_v2.py`, `phone/androidtv/{RemoteKeys,RemoteLink}.java` | Small | A TV that ignores it: `POWER` once, after 3 s | Send only `POWER` | Double that ignores `WAKEUP`; real TV |
| 6 | **Wait for the proof on the phone.** `powerOn()` returns before the TV answers | `RemoteLink.powerOn`, `TvSessions.turnOn` | `phone/androidtv/RemoteLink.java`, `phone/core/TvLimits.java` | Small | The answer takes some seconds more | Limit of 0 | Double that turns on late |
| 7 | **The guide of each family, once**, after a failure | Table of settings; exists only for TCL | `web/ui/wake-notice.*`, `web/data/tv-notice-texts.ts` | Medium | A menu that changed: say that names vary | Hide the notice | Shown once per TV; closed stays closed |
| 8 | **Ask a Samsung its power before opening the channel** when nobody asked to turn it on | [9]; both sides open first and read later | `agent/adapters/tv_samsung.py`, `phone/samsung/SamsungFamily.java` | Small | One more request at each opening | Remove the reading | Double: `standby` and no channel opened |
| 9 | **Keep the cable and the Wi-Fi address of the TV.** The phone knows only `wifiMac` of a Samsung | `TvLocator.learn_mac`; one project sends to a list [21] | `phone/core/PairedTv.java`, `phone/samsung/SamsungInfo.java`, `agent/core/tv/locator.py` | Medium | A change in the stored list: read the old one | Ignore the second address | Two addresses, two packets |
| 10 | **Read the TCL setting on the phone**, with the ADB already accepted | Exists only on the computer | `phone/adb/{AdbTvs,AdbText}.java`, `web/ui/wake-notice.ts` | Small | One more fixed command, which only reads | Remove the reading | Same cases as `test_tv_wake_settings.py` |
| 11 | **Turn on by a box on HDMI.** Helps when the TV itself cannot be woken | [23]; a waking Android player runs One Touch Play [25], unless its power control is off | `web/data`, `phone/core/TvSessions.java` | Medium | Changes the input: the person chooses the box once | Forget the choice | Real box; read the state of the TV after |
| 12 | **LG webOS as a family**, with the wake and the reading of its setting | [4][12][13][24] | New package in `phone`, new driver in `agent` | Large | A new pairing to maintain | Do not offer the family | Doubles, then a real TV |

Improvements 1, 5 and 6 share the steps of "Order of tries"; 1 alone may use `POWER`, and 5 changes the key later.

## Tests that need a real TV

Do each one per family, first over cable and then over Wi-Fi, and write down the model and the version of the system.

| Question | Test |
|---|---|
| Which standby is it? | After turning off, at 10 s, 1 min, 10 min and 2 h: `nc -z -w 2 <tv> <port>` (6466 Android TV, 8001 Samsung, 8060 Roku) |
| Does it obey the packet? | With no port answering, send the packet every second for 40 s; note the second when the port answers and when the screen lights |
| Does it obey `WAKEUP`? | With the port answering, send 224 by Remote v2; the TV must send `remote_start` with `started` true. Send it again: nothing may change |
| Does opening the channel turn a Samsung on? | In standby, open port 8002 with the saved token and send no key; read `PowerState` before and 5 s after |
| Is the Roku field true? | Read `supports-wake-on-wlan`, turn Fast TV Start off, wait until 8060 is silent, send the packet to `wifi-mac` |
| What does a power cut do? | Take the plug out for 1 min, put it back, do not touch the remote, and repeat the second test |

## Looked at and refused

- **Cloud of the maker** (SmartThings, ThinQ, Google Home, Alexa): sends to a third party when the TV is used.
  [ADR 0049](../../adr/0049-entradas-da-samsung-por-nome.md) already weighs an optional SmartThings link for inputs; power
  alone does not justify it.
- **Cast session**: puts an app on the screen to get a side effect, and no source about the standby could be opened.
- **Infrared**: needs the emitter in the phone and a table of codes per maker, and gives no answer. It is worth another look only for
  codes proved to turn on and never off.
- **Fire TV as a family**: needs developer options and ADB, and can leave the network for most of each hour [8]. The path of
  its setting can go in the guide if the family is ever added.
- **Keeping the TV awake by asking all the time**: raises the standby power [15] and acts without the owner asking.
- **Changing the TV setting by ADB or by the network**: it is a choice about power use, so the person makes it on the TV.
- **Packet to the last address of the TV**: one project adds a temporary ARP entry for it [21], one more thing to maintain. The
  same project calls the subnet broadcast the most likely to work [26], which UniOver uses.
- **Packet from outside the house, or a port open on the router**: a new open door. The computer already sends it from inside.
- **Turning on by voice shortcut**: the list of actions leaves it out on purpose (`SiriTokenTests.cs`).

## The first three to build

### 1. Turn a TV on through the computer

> Today `POST /api/v1/tv/wake` sends `tv.wake.v1`, which only opens the session, so "Ligar a TV" never turns a TV on through
> the computer. Create the agent message `tv.power.on.v1`, with an empty body, and the capability of the same name, following
> `tv.power.off.v1` in `contracts/agent`, in the agent and in the API. In `TvSessionManager`, add `power_on()`: with the TV
> told as on, answer `already_on` and send nothing; with the TV on the network and told as off, send the power key once and
> wait up to 5 s for the TV to say it is on; with the TV off the network, use the existing `NetworkWake` and answer `waking` at
> once, without holding the queue of commands. When the open session does not tell the power, answer `uncertain` and send no
> key. Keep the 10 s and 60 s guards. For a Roku, send `PowerOn`. In the API, add a route with the same permission as `/wake`; for an agent without the
> capability, do what `/wake` does today. In the site, call it only where the person asked (`wake(power = true)`), never from
> the periodic call. Tests, seen failing first: off the network gives one packet and no key; on the network and off gives one
> key; on gives nothing; `tv.wake.v1` still sends nothing in all of them. Leave the voice shortcuts as they are.

### 2. Repeat the wake packet while waiting

> The computer and the phone send the wake packet once and then only wait. A Samsung may need up to a minute after being turned
> off to obey, and one lost packet ends the try. In `core/tv/session_wake.py`, make `NetworkWake.follow` send the packet again every
> second until the TV answers or 40 s pass (25 s today), and stop at the first answer. In `TvSessions.awaitStart`, do the same
> between two tries, and raise `TvLimits.wakeWaitMs` to 30 s: with the last try to connect (5 s) it still fits the 40 s of
> `PHONE_WAKE_MS` in `phone-tvs.ts`. Ports, addresses and the check of the network do not change. Stop when the
> person leaves the screen or asks for something else, as the wait does today. Tests with a false clock: a TV that answers at
> 10 s gets no packet after it; a TV that never answers gets at most one packet a second and none after the limit; a failed send
> does not end the wait. Update the values in `apps/mobile/README.md`.

### 3. Turn a Roku on from the phone

> In the Android app a Roku has no way to turn on, while the computer already sends `PowerOn`. In `RokuInfo`, read `power-mode`,
> `wifi-mac`, `ethernet-mac` and `supports-wake-on-wlan` from `/query/device-info`. In `RokuFamily`, keep the hardware address of
> the paired TV, also for one paired before this change, when its serial number proves which one it is. Add `Feature.WAKE` and
> `RokuLink.powerOn()`: when `power-mode` is not `PowerOn`, send `POST /keypress/PowerOn` once, then read the mode until it is
> `PowerOn` or 5 s pass. An answer without `power-mode` sends nothing. Tell the state as `on` or `off` when the Roku gives the
> mode; today it is always `unknown`. The wake packet needs no new code: it goes out when the family has `WAKE` and the TV has
> an address. Tests with the HTTP double: off gives one `PowerOn`; on gives none; no mode gives none; a lost answer is not sent
> again; an old paired TV learns its address. Update the table of families in `apps/mobile/README.md`.

## Sources

Opened on 27 December 2026, at the version in each link. The projects were changed in 2025 or 2026, except [7] (2024).

- [1] Home Assistant, [Android TV Remote player](https://github.com/home-assistant/core/blob/1d96e7e19d4277b950977b643c9e1ae5ddc0ae18/homeassistant/components/androidtv_remote/media_player.py); [2] openHAB, Philips [wake](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.androidtv/src/main/java/org/openhab/binding/androidtv/internal/protocol/philipstv/WakeOnLanUtil.java) and [power](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.androidtv/src/main/java/org/openhab/binding/androidtv/internal/protocol/philipstv/service/PowerService.java)
- [3] openHAB, [Samsung TV binding](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.samsungtv/README.md) and [its handler](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.samsungtv/src/main/java/org/openhab/binding/samsungtv/internal/handler/SamsungTvHandler.java); [4] LGTV Companion, [read me](https://github.com/JPersson77/LGTVCompanion/blob/b3206abfc35053b2d7cf2acfd0c0bd51978c3b86/README.md)
- [5] openHAB, [Roku binding](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.roku/README.md); [6] python-rokuecp, [answer of a Roku TV with system 11.5](https://github.com/ctalkington/python-rokuecp/blob/16c54197bce99892173b5964b07bfb8bec399280/tests/fixtures/device-info-c147x.xml)
- [7] python-androidtv, [commands](https://github.com/JeffLIrion/python-androidtv/blob/343b74ea7bb3d159f8a715190b4b9d8c00c2c0fd/androidtv/constants.py); [8] Home Assistant, [Android Debug Bridge](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/androidtv.markdown)
- [9] Home Assistant, [Samsung bridge](https://github.com/home-assistant/core/blob/1d96e7e19d4277b950977b643c9e1ae5ddc0ae18/homeassistant/components/samsungtv/bridge.py); [10] Home Assistant, [Android TV Remote](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/androidtv_remote.markdown)
- [11] Home Assistant, [Samsung Smart TV](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/samsungtv.markdown); [12] Home Assistant, [LG webOS TV](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/webostv.markdown)
- [13] LGTV Companion, [command line](https://github.com/JPersson77/LGTVCompanion/blob/b3206abfc35053b2d7cf2acfd0c0bd51978c3b86/Docs/Commandline.md); [14] Home Assistant, [Roku](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/roku.markdown); [15] Home Assistant, [Sony Bravia TV](https://github.com/home-assistant/home-assistant.io/blob/58d4a1f1720571af6744ff5ca3431c65de2398c1/source/_integrations/braviatv.markdown)
- [16] Android, [KeyEvent](https://developer.android.com/reference/android/view/KeyEvent); [17] androidtvremote2, [messages](https://github.com/tronikos/androidtvremote2/blob/387de891bd7d0cacf44ede7841470db153c53009/src/androidtvremote2/remotemessage.proto) and [session](https://github.com/tronikos/androidtvremote2/blob/387de891bd7d0cacf44ede7841470db153c53009/src/androidtvremote2/remote.py); [18] Android, [permissions](https://developer.android.com/reference/android/Manifest.permission)
- [19] Android, [ConsumerIrManager](https://developer.android.com/reference/android/hardware/ConsumerIrManager); [20] LGTV Companion, [preferences](https://github.com/JPersson77/LGTVCompanion/blob/b3206abfc35053b2d7cf2acfd0c0bd51978c3b86/Common/preferences.h); [21] LGTV Companion, [wake loop](https://github.com/JPersson77/LGTVCompanion/blob/b3206abfc35053b2d7cf2acfd0c0bd51978c3b86/LGTV%20Companion%20Service/web_os_client.cpp)
- [22] openHAB, [Samsung wake](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.samsungtv/src/main/java/org/openhab/binding/samsungtv/internal/WolSend.java); [23] Android, [One Touch Play](https://github.com/aosp-mirror/platform_frameworks_base/blob/1cdfff555f4a21f71ccc978290e2e212e2f8b168/services/core/java/com/android/server/hdmi/OneTouchPlayAction.java); [24] openHAB, [LG webOS binding](https://github.com/openhab/openhab-addons/blob/678cdede38c2628fbf1a2ed74bb66d5daa777f4c/bundles/org.openhab.binding.lgwebos/README.md)
- [25] Android, [playback device](https://github.com/aosp-mirror/platform_frameworks_base/blob/1cdfff555f4a21f71ccc978290e2e212e2f8b168/services/core/java/com/android/server/hdmi/HdmiCecLocalDevicePlayback.java); [26] LGTV Companion, [network options](https://github.com/JPersson77/LGTVCompanion/blob/b3206abfc35053b2d7cf2acfd0c0bd51978c3b86/LGTV%20Companion%20UI/lgtv_companion_ui.cpp)
