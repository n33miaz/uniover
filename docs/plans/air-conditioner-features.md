# What an air conditioner can do, and what the screen offers

A study, with no product code. It lists the functions of the app of the maker (LG ThinQ), of the remotes and of the official
cloud, and turns them into one contract, so that a home that uses that app prefers this module.

Sources were consulted on 27 December 2026. **[read]** was opened. **[search]** was seen only as the result of a search: the sites
of the makers, the stores and most forums could not be opened from here, so those claims are weaker. **[hypothesis]** needs a real
unit. No real unit was used. Versions: [SDK 1.0.15](https://github.com/thinq-connect/pythinqconnect/tree/bfeb37f75ae001c231dbcde771e4152b30f82346), [Home Assistant of 27 December 2026](https://github.com/home-assistant/core/tree/fa71362ae97e8c0676606e2dce996f389013b562/homeassistant/components/lg_thinq), [`rethink` of 12 December
2026](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices) (read for facts about units; its code is not used), [IRremoteESP8266 2.9.0](https://github.com/crankyoldgit/IRremoteESP8266/tree/1e2f0f3ef0a93cbf2a8ddb2e95130f8f4c584b3f/src). "Today" is the code of the
branches `feature/climate-api` and `feature/climate-web`.

## The answer in short

1. The cloud carries the daily control of an LG unit. **It does not carry** jet, fixed vane positions, the 80/60/40 % limits, auto
   dry, sound, live power, weekly schedules or the AI modes. The screen never promises them for a unit reached only by the cloud.
2. **The model name does not say what a unit has.** Two units of one family have [different winds](https://github.com/home-assistant/core/tree/fa71362ae97e8c0676606e2dce996f389013b562/tests/components/lg_thinq/fixtures) in the tests of Home Assistant.
   Only the profile of each unit decides.
3. The contract needs **one list of controls per unit** instead of one field per function.
4. The limit of the cloud is **per hour and not published**, so every idea below says how many calls it makes.
5. The best advantages cost few calls: one touch for the whole home, energy and cost by unit, one screen for every brand.

## 1. What the app of the maker does

U: the [code that talks to the units](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices/ac), whose notes say what the app shows. H: the [page of the official integration](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/lg_thinq.markdown).

| Group | Function | Evidence |
|---|---|---|
| Control | Power | read, H |
| | Modes: cool, dry, fan, heat, auto; "AI" where a cooling-only unit has no auto; energy saver on window units | read, U |
| | Target, by half degree on wall, window and cassette units | read, U |
| | Wind: super low, low, low-medium, medium, medium-high, high, power, and natural, shown as "Auto" | read, U |
| | Up and down: six fixed positions, and swing | read, U |
| | Left and right: five fixed positions, left half, right half, and swing | read, U |
| | Jet: strong air for 30 minutes, in cool and, on some units, in heat | read, U |
| | AI Air, Soft Air: the unit chooses the air, or keeps it away from people. AI Care, on newer wall units | read, U, [read](https://github.com/thinq-connect/pythinqconnect/issues/69) |
| | Energy limit of 80, 60 or 40 %; only on or off on other units | read, U |
| | Display light: on and off; off, 50 and 100 % on a cassette. Sources disagree about wall units | [read](https://github.com/thinq-connect/pythinqconnect/issues/74), [read](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices) |
| | Sound of the unit, on a cassette and not on the wall unit compared with it | [read](https://github.com/thinq-connect/pythinqconnect/issues/74) |
| | Air purifying (ion) | read, U |
| | Auto dry after cooling: up to 20 minutes on a wall unit; 10, 30 or 60 on a cassette | read, U |
| | Low heating: about 10 °C in an empty home | read, U |
| | Open window detection, on units that have it | read, U |
| | Presence sensor that saves energy in an empty room, on newer units | [search](https://www.lg.com/global/newsroom/news/eco-solution/lg-reveals-latest-dualcool-ai-air-conditioner-with-enhanced-ai-technologies/) |
| | Humidity of the room; dust (PM1, PM2.5, PM10) and odor, where there is a sensor | read, H |
| Time | Turn on in, turn off in: up to 24 hours | read, U |
| | Sleep: turns off after up to 7, 8 or 12 hours, by unit, and raises up to 2 °C while cooling | read, U |
| | Sleep+: learns and adjusts degrees and wind while the sleep timer runs | read, U |
| | Schedule screen; [weekly](https://media.us.lg.com/m/4dc9fcaac8e8c71a/original/UM_Smart_ThinQ-pdf.pdf), in a manual [search] | [read](https://github.com/anszom/rethink/issues/302) |
| | Notice at a chosen distance from home, to turn the unit on | [search](https://www.lg.com/my/lg-experience/helpful-hints/the-smart-way-to-control-your-air-conditioner/) |
| Information | Energy used, by period, on units that count it | [read](https://github.com/thinq-connect/pythinqconnect/issues/37) |
| | Power at this moment, in watts | [read](https://github.com/thinq-connect/pythinqconnect/issues/37) |
| | Goal of energy or of cost, with a notice when it is passed; the person types the tariff | [search](https://www.lg.com/in/magazine/energy-manager-explained/) |
| | Filter: time left and life, and a notice to clean it | read, U, [search](https://www.lg.com/my/lg-experience/helpful-hints/the-smart-way-to-control-your-air-conditioner/) |
| | Errors and Smart Diagnosis | [search](https://www.lg.com/in/air-conditioners/air-conditioners-with-wifi-connectivity) |
| Home | Homes with a name; members by invitation or QR code | [search](https://apps.apple.com/app/id993504342) |
| | Routines, and one touch for all: Coming Home (as it was), Holiday, Away (off), Sleep (off in 60 minutes) | [search](https://www.lg.com/sg/support/product-support/troubleshoot/help-library/cs-CT30000720-20153120778321/) |
| | Watch: a build for Wear OS, 5.1.30310 of 1 June 2026; what it controls is not known | [search](https://www.apkmirror.com/apk/lgelectronics/lg-thinq-wear-os/) |
| | Voice: Google Assistant and Alexa | [search](https://www.lg.com/br/ar-condicionado-residencial/dual-inverter-split/s3-q09aa33c/) |
| Not found | Silent outdoor unit; rooms; different roles for members; history of who did what; a widget ([a review asks for one](https://apps.apple.com/app/id993504342)) | - |
| Units | Add by the Wi-Fi of the unit or its code (see [air-conditioner-pairing.md](air-conditioner-pairing.md)); remove | [search](https://www.lg.com/sg/support/product-support/troubleshoot/help-library/cs-CT30000720-20153120778321/) |

## 2. What each remote has

**LG, by family.** The infrared library [read](https://github.com/crankyoldgit/IRremoteESP8266/blob/1e2f0f3ef0a93cbf2a8ddb2e95130f8f4c584b3f/src/ir_LG.h) knows four AKB families and an older one. All send power, mode, 16 to 30 °C in
whole degrees and wind; AKB74395308 and AKB75215403 add nothing that it tells apart. The others:

| Remote | What it adds |
|---|---|
| AKB74955603, AKB73315611 | Display light, six vertical positions, swing, one more low speed |
| AKB73757604 | Left and right swing, and up to four vanes set one by one |
| 6711A20083V (older) | Vertical swing only as a toggle |
| AKB76038403 | Named by owners of [current wall units](https://github.com/home-assistant/core/issues/167433) [read]; its codes are not in the library |
| PREMTB001, PREMTBB01 (wired) | [Weekly on and off, holidays, ventilation](https://www.lgklimaat.be/Media/Downloads/premtbb01-premtb001.pdf) [search]; the rest was not found |
| Current splits sold in Brazil | [Manuals](https://cdn2.centralar.com.br/centralar/mds/manuais/lg/inverter/2127/ar-condicionado-split-hw-dual-inverter-voice-art-cool-lg-12000-btus-quentefrio-220v-s4nw12jarpaeb2gamz-2127-manual.pdf) name JET MODE, ENERGY CTRL, COMFORT AIR, LIGHT OFF, SLEEP, SWING [search] |

**All brands.** Plain text is a name found in a manual **[search]**: [Samsung](https://www.samsung.com/in/support/home-appliances/samsung-windfree-air-conditioner-how-to-use-the-remote/), [Midea and Springer](https://strar.vteximg.com.br/arquivos/manual-do-usuario-Springer-Midea-Inverter-xtreme-save.pdf),
[Gree](https://gree.com.br/wp-content/uploads/2025/12/Manual-G-Prime-Inverter-Compact-Rev.001_FULL_compressed.pdf), [Daikin](https://www.daikin.eu/content/dam/document-library/operation-manuals/ac/split/ftxc-e/FTXC-E_Operation%20manual_3PPT621306-4D_Portuguese.pdf), [Electrolux](https://www.taqi.com.br/file/general/ar-condicionado-electrolux-eco-turbo-7000.pdf), [Elgin](https://static1.efacil.com.br/wcsstore//AuroraStorefrontAssetStore/PDP/elgin/2224283-manual.pdf), [Philco](https://www.leverosintegra.com.br/download/manuais/philco/manual-de-instrucoes-unificado-philco-hw-inverter.pdf), [TCL](https://www.leverosintegra.com.br/download/manuais/TCL/manual-ar-condicionado-hw-inverter-tcl-t-pro.pdf),
[Fujitsu](https://br.fujitsu-general.com/shared/br/pdf-fcbr-om-asbg36lmta-pt-02.pdf). *Italic* is the name in the code of a project **[read]** ([infrared](https://github.com/crankyoldgit/IRremoteESP8266/tree/1e2f0f3ef0a93cbf2a8ddb2e95130f8f4c584b3f/src), [Midea](https://github.com/mill1000/midea-msmart/blob/e92efc5166d3bdaad43993cf63828a272dd65616/msmart/device/AC/device.py), [Gree](https://github.com/cmroche/greeclimate/blob/ad9efaf183b3829ab0dbe0366b2a3fd59bbe1584/greeclimate/device.py),
[Fujitsu](https://github.com/bigmoby/pyfujitsugeneral/blob/6cd1d06f2f53fc1e6f22fa77f50e91196a44cdef/pyfujitsugeneral/splitAC.py)), which may not be the printed one. "-" is not found, which is not the same as absent.

| Word on the screen | LG | Samsung | Midea, Springer | Gree | Daikin | Electrolux | Elgin | Philco | TCL | Fujitsu |
|---|---|---|---|---|---|---|---|---|---|---|
| Turbo | JET MODE | *Powerful* | Turbo | TURBO | POWERFUL | Turbo | Turbo | TURBO | TURBO | POWERFUL |
| Econômico | ENERGY CTRL | *Econo* | *Eco* | *Power save* | ECONO | - | - | Eco | ECO | ECONOMY |
| Dormir | SLEEP | Good Sleep | Dormir | SLEEP | *Sleep* | Dormir | Dormir | DORMIR | DORMIR | SLEEP |
| Sem Vento Direto | COMFORT AIR | WindFree | Brisa | - | COMFORT | - | - | - | - | - |
| Silencioso | - | *Quiet* | *Silent (outdoor)* | *Quiet* | QUIET (outdoor) | - | - | - | MUTE | *Low noise (outdoor)* |
| Sobe e Desce | SWING | *Swing* | *Swing* | *SwingV* | *SwingV* | Brisa | Swing | OSCILAR | *SwingV* | *Swing* |
| De Lado a Lado | *SwingH* | *SwingH* | *Horizontal* | *SwingH* | *SwingH* | - | - | - | *SwingH* | *Swing H* |
| Luz do Visor | LIGHT OFF | Display | *Display* | LIGHT | *Light* | Display | Visor | DISPLAY | DISPLAY | - |
| Som | - | *Beep* | *Beep* | *Buzzer* | *Beep* | - | - | - | - | - |
| Secar por Dentro | Auto Clean | Clean | - | X-FAN | *Mold* | Autolimpeza | - | - | - | - |
| Limpar por Dentro | - | - | Limpeza | - | *Clean* | - | Limpar | - | AUTO LIMPEZA | *Clean* |
| Purificar | *Air purify* | *Ion* | *Purifier* | *Health* | *Purify* | - | - | - | HEALTH | *Filter* |
| Temperatura no Controle | - | - | Siga-me | I FEEL | - | Siga-me | Conforto | - | Siga-me | - |
| Casa Vazia | *Low heating* | - | *Freeze protection* | *Steady heat* | - | - | - | - | - | 10 °C HEAT |
| Presença | - | - | - | - | *Sensor* | - | - | - | - | - |
| Ligar em, Desligar em | Timer | *Timer* | Timer | Timer | *Timer* | Timer | - | - | TIMER | TIMER |

- **Names that mislead. Brisa** is the indirect air at Midea and the vertical swing at Electrolux. **Conforto** is the direction of the air at LG and the
  sensor in the remote at Elgin. So the screen uses its own word and never the one of the brand.
- **Econômico** is a limit of power at LG and a milder target at Fujitsu. One word, and the unit does what its maker decided.
- **Dormir** ends by turning off at LG and Midea; at Elgin and Philco the manuals speak of a slow change of degrees.
- **Secar** dries after use; **Limpar** is a cycle that turns the unit off at the end. They stay two words. **Temperatura no Controle** needs
  the remote in the room: the app cannot do it and does not show it.

## 3. What the official cloud can do

[Properties of the SDK](https://github.com/thinq-connect/pythinqconnect/blob/bfeb37f75ae001c231dbcde771e4152b30f82346/thinqconnect/devices/air_conditioner.py) [read], values of the [profiles in the tests](https://github.com/home-assistant/core/tree/fa71362ae97e8c0676606e2dce996f389013b562/tests/components/lg_thinq/fixtures) [read]. R is read, W is written. A command that
does not fit the moment is refused with [codes 2301 to 2305](https://github.com/thinq-connect/pythinqconnect/blob/bfeb37f75ae001c231dbcde771e4152b30f82346/thinqconnect/thinq_api.py) (off, state, error, mode).

| Function | Property and values | R | W | When |
|---|---|---|---|---|
| Power | `operation.airConOperationMode`: `POWER_ON`, `POWER_OFF` | Yes | Yes | Always. The official integration waits 2 s before the next command |
| Mode | `airConJobMode.currentJobMode`: `COOL`, `AIR_DRY`, `FAN`, `AIR_CLEAN` in the tests; `HEAT`, `AUTO`, `ENERGY_SAVING`, `AROMA` in the integration | Yes | Yes | Unit on |
| Degrees | `temperatureInUnits`: `target`, `coolTarget`, `heatTarget`, `autoTargetTemperature`, with min, max, step. Two targets at once: `twoSetTemperatureInUnits` | Yes | Yes | The mode of the property. Tests: 18 to 30, step 1 |
| Room degrees | `currentTemperature` | Yes | No | Arrives [every 6 to 15 minutes](https://github.com/thinq-connect/pythinqconnect/issues/36) in one report |
| Wind | `airFlow.windStrength`: `SLOW`, `LOW`, `MID`, `HIGH`, `AUTO` | Yes | Yes | Unit on |
| Finer wind | `windStrengthDetail`: adds `BREEZE`, `NATURE`, `SLOW_LOW`, `LOW_MID`, `MID_HIGH`. LG says [`NATURE` is the `AUTO`](https://github.com/thinq-connect/pythinqconnect/issues/43) | Yes | Yes | Unit on |
| Wind by number | `windStep`: 1 to 7, or 1 to 5; only [where the app shows a number](https://github.com/thinq-connect/pythinqconnect/issues/34) | Yes | Yes | Unit on |
| Swing | `windDirection.rotateUpDown`, `rotateLeftRight`: true, false. On larger units also `swirlWind`, `forestWind`, `airGuideWind`, `highCeilingWind`, `autoFitWind`, `concentrationWind`, `mannerWind`, `longPowerWind` | Yes | Yes | Unit on, by profile |
| Energy saving | `powerSave.powerSaveEnabled`: true, false | Yes | Yes | By profile; no steps |
| Display light | `display.light`: `ON`, `OFF`. [Refused by a cassette and a wall unit](https://github.com/thinq-connect/pythinqconnect/issues/74) that show it in the app | Yes | Yes | By profile |
| Air purifying | `operation.airCleanOperationMode`: `START`, `STOP` | No | Yes | By profile |
| Air monitoring | `airQualitySensor`: `PM1`, `PM2`, `PM10`, `humidity`, `odorLevel`, `totalPollutionLevel` | Yes | No | By profile. `monitoringEnabled` (`ON_WORKING`, `ALWAYS`) is also W |
| Turn on in, off in | `timer.relativeHourToStart`, `...ToStop` and minutes; `UNSET` clears. By the clock: `absoluteHourToStart`, `...ToStop` | Yes | Yes | [Without the minutes it is accepted and ignored](https://github.com/home-assistant/core/issues/198690) |
| Sleep | `sleepTimer.relativeHourToStop` and minutes | Yes | Yes | By profile |
| Filter | `filterInfo.usedTime`, `filterLifetime`, `filterRemainPercent` | Yes | No | By profile |
| Error | `runState.currentState`: `NORMAL`, `ERROR`, [sent by the cloud and dropped by the SDK](https://github.com/thinq-connect/pythinqconnect/issues/65) | Yes | No | No code of the error |
| Energy | `GET devices/energy/{id}/usage`, `DAILY` or `MONTHLY`, in Wh | Yes | - | Only if the energy profile lists `energyUsage`, and the token has that permission |
| Water full | Push `WATER_IS_FULL`, the only one listed for this type | Yes | - | Units with a tank |
| Change of state | `POST event/{id}/subscribe`, up to 4,464 hours, delivered by MQTT | Yes | - | Needs a connection that never closes |

**Only in the app of the maker:** [jet](https://github.com/thinq-connect/pythinqconnect/issues/45); [fixed positions, and each vane of a cassette](https://github.com/thinq-connect/pythinqconnect/issues/72); the energy limit in steps; AI
Air, Soft Air and [AI Care](https://github.com/thinq-connect/pythinqconnect/issues/69); auto dry; the ion of [the wall units that asked for it](https://github.com/home-assistant/core/issues/167433); [sound](https://github.com/thinq-connect/pythinqconnect/issues/74); [power in
watts](https://github.com/thinq-connect/pythinqconnect/issues/37); low heating; open window; Sleep+; the weekly schedule; the code of an error; the goal of cost; rooms, members and
routines. LG answered in July and August 2026 that it will "internally review" jet, positions, ion and power. No date.

**The limit.** LG says there is a [limit per hour, and gives no number](https://github.com/thinq-connect/pythinqconnect/issues/14); it [recommends events](https://github.com/thinq-connect/pythinqconnect/issues/10) instead of reading often.
Commands always count. Today the module makes, for six units, 13 calls at the first opening, 7 at the next ones, and 2 or 3 per
command. A day of 10 openings and 10 commands is about 106 calls. The screen reads when it opens and never on a clock.

## 4. Differences between models

The list of units gives a type, a model name and a nickname; no capacity and no kind of unit [read](https://github.com/home-assistant/core/tree/fa71362ae97e8c0676606e2dce996f389013b562/tests/components/lg_thinq/fixtures).

| Difference | How the profile says it | What the screen does |
|---|---|---|
| Cooling only, or heating too | `HEAT` is in the values of the mode, or not | Shows the modes that exist. One mode only: no row of modes |
| 9,000 or 24,000 BTU/h | It does not. Wall units of [12,000 and 24,000](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices) share `RAC_056905_WW` | Nothing. No limit is guessed from the size |
| Wall | Up to nine winds; swing in one or two directions, or none | One row with at most five winds; the others inside "Mais" |
| Portable (`POT`) | Swing only on or off; whole degrees; perhaps `WATER_IS_FULL` | "Esvazie a água" as a notice, only when it comes |
| Window (`WIN`) | `ENERGY_SAVING` as a mode | Shown as Econômico, not as a sixth mode |
| Cassette (`CST`) | `swirlWind` on four ways, `rotateLeftRight` on one way [read](https://github.com/thinq-connect/pythinqconnect/issues/72) | Switches with their own words |
| Ducted (`DUCT`) | No swing expected; [only basic control was tested](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices) [hypothesis] | No row of air direction |
| Multi-split | Each indoor unit is a separate unit. Heat in one room and cool in another may be refused [hypothesis]. Most [report no power of their own](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices/ac) | Energy hidden without data, never zero. After a refusal: "Outro ar da casa está em outro modo" |
| No degrees in this mode | Only `coolTargetTemperature` exists, and the mode is another | Dial without turning, with "Só no Frio" |
| No sensor of the room; no timer, as in both wall units of the tests; no filter data | The property is absent. [One unit has none, though the app shows it](https://github.com/home-assistant/core/issues/173380) | Hidden. The dial shows only the target |

**Three states for a control, never a fourth.** The unit has it and accepts it now: shown. It has it and not now: shown, off, with one
short reason ("Só no Frio", "Ligue o ar"). It does not have it: not shown, with no message. A control refused with 2207 while the
profile lists it is hidden until the profile is read again.

## 5. What people complain about

| Complaint | Where | What this module does |
|---|---|---|
| The unit takes long to open and the phone gets hot; the app closes by itself | [Store](https://justuseapp.com/en/app/993504342/lg-thinq/reviews), [a complaint of 2020](https://www.reclameaqui.com.br/lg-electronics/aplicativo-lg-thinq-para-dispositivos-smart-nao-funciona_PxG-M9PhKy3ZjpvY/) [search] | Shows the last known state at once, with its time, and reads after |
| A card no longer opens its controls after an update (another brand, October 2026) | [Reviews of SmartThings](https://unstar.app/blog/smartthings-update-cant-open-devices-tv-remote-gone-reviews-2026) [search] | The dial is the first screen; no card in the middle |
| Signed out, and no unit listed | [An outage](https://community.home-assistant.io/t/lg-thinq-not-working/1011111) [search] | One session of this app; a token that ends has its own message and keeps the last state |
| Nothing works in the official app after a block of the account | [May 2026](https://github.com/ollo69/ha-smartthinq-sensors/issues/961) [read]: accounts used by an unofficial service | Only the official cloud; a pause when it asks for one |
| Advertising that cannot be removed, and by notification | [One review](https://play.google.com/store/apps/details?id=com.lgeha.nuts), [one comment](https://www.appbrain.com/app/lg-smartthinq/com.lgeha.nuts) [search] | None, ever |
| Schedule does not save; a timer is accepted and never applied | [A forum of 2020](https://lgcommunity.us.com/discussion/13748/thinq-app-cant-set-schedule) [search]; [units outside the usual setup](https://github.com/anszom/rethink/issues/302) [read]; [an integration](https://github.com/home-assistant/core/issues/198690) [read] | Says "Confirmado pelo ar" only after reading the timer back; request 1 of section 8 |
| Energy stopped appearing | [Two complaints](https://www.reclameaqui.com.br/lg-electronics/app-lg-thinq-nao-registra-o-consumo-de-energia-do-ar-condicionado_G6N-oICkMJAY6tz4/) [search]; [it times out](https://github.com/orgs/home-assistant/discussions/3840) [read] | Closed days are kept here, and still appear when the maker fails |
| Refuses a phone with root; asks for the location | [Notes of a developer](https://github.com/anszom/rethink/wiki/PieceOfCrapp) [read]; [store](https://apps.apple.com/app/id993504342) [search] | Works in the browser and never asks where the person is |
| The unit is lost after a fault in the Wi-Fi and has to be added again | [A forum](https://lgcommunity.us.com/discussion/1648/smartthinq-device-constantly-loses-connection) [search] | Not solved by the cloud. Says what to look at: power, then Wi-Fi |

Searched for and not found: a schedule lost by an update, and a complaint about the steps to change one degree. Both stay as rules: a
saved schedule is read back, and one degree is one touch after opening.

## 6. Better than the app of the maker

Three things can act with the screen closed, and none is paid: **the unit** (its own timers), **an Android phone** (the exact alarm of
[ADR 0048](../../adr/0048-desligamento-agendado-pelo-celular.md), if it is on and has internet) and **the agent**, while the computer
is on. The free host of the API [stops without traffic](air-conditioner-pairing.md), so its own clock is not a worker; a request
of the phone wakes it. No push exists in the repository; the Android app has local notices. Calls are per day, for six units.

| # | Idea | Benefit and evidence | Needs | Calls | Size | Risk |
|---|---|---|---|---|---|---|
| 1 | One touch turns the whole home off | Leaving home is one act; the app has it as a mode, [Away](https://www.lg.com/sg/support/product-support/troubleshoot/help-library/cs-CT30000720-20153120778321/) | API | Up to 19 per touch | Small | One unit fails: each has its own answer |
| 2 | Scenes: "Dormir" turns off the living room and sets the bedroom | As 1 | API, one table | Up to 19, plus 1 per extra change | Medium | Refused changes: the scene is checked when saved |
| 3 | Fresh until I sleep: degrees rise in the night | LG raises 2 °C only with its sleep timer; two wall profiles have none | Phone alarm | 9 per unit, 54 | Medium | Phone off: stops at the last value, and off by the timer of the unit |
| 4 | Schedule by weekday, also for units without one | The cloud has no weekly schedule | Phone alarm, or the unit's timer set up to 24 hours before | 36, with on and off | Large | Two owners of one timer: one keeper per unit, as with the TV |
| 5 | Filter by hours of real use | [Used hours are in the state](https://github.com/home-assistant/core/tree/fa71362ae97e8c0676606e2dce996f389013b562/tests/components/lg_thinq/fixtures) | API | 0 more | Small | Used and left may be swapped (hypotheses) |
| 6 | Energy and cost of the month, by unit | Asked for [again](https://github.com/thinq-connect/pythinqconnect/issues/37) and [again](https://github.com/home-assistant/core/issues/171794) | API, one table | 6 | Medium | No data on some units: hidden |
| 7 | Warning of a unit left on, at an hour the person chose | LG only warns about a goal of energy | Phone alarm and local notice | 7 | Small | Phone off: no warning, said when it is created |
| 8 | The same screen for every brand | Section 2: ten vocabularies for the same functions | Section 7 | 0 | Medium | A function lost in translation: a test per family |
| 9 | Sharing with an end date, for a guest | Nothing like it was found in the app | The sharing of the first study | 0 | Small | Time zone: ends at an instant, checked at each request |
| 10 | Shortcut in the TV control: "Ar da Sala" | Film and cold in one place | Web only | 7 to read, 3 to act | Small | Clutter: only when chosen |
| 11 | Who changed it, and when | Not found in the app | API, own commands only | 0 | Small | The remote leaves no name: "pelo controle ou outro app" |
| 12 | Shortcut on the phone to one unit or one scene | [A review asks for a widget](https://apps.apple.com/app/id993504342) [search] | Android and web manifest | 10 per use | Small | A touch by mistake: it opens the unit, and does not act |

- **Refused: reading every few minutes, and for now events by MQTT.** Six units every 5 minutes are 1,728 states a day, 72 in each hour,
  against a limit that nobody knows. Events cost 6 calls a day when renewed daily, and need a connection always open: the present
  host cannot keep one, and the agent can only while the computer is on. Ideas 3, 4 and 7 act at a chosen time instead.
- **Alarms need a permission of their own.** With the page closed, the phone has no session to use. Ideas 3, 4 and 7 need a
  decision record first: a permission for one unit and one action, that ends by itself.

## 7. The contract that is missing

Today: `state` and `can` with fixed fields, `POST /units/{id}/state` and `off-timer`. A new function costs a field
in each, and code in the screen. The extension is **one list, `controls`**, in the answer, and **one object, `set`**, in the command.

| Part | Rule |
|---|---|
| `id` | From a closed list of the API. Never the name used by the maker |
| `kind` | `switch` (true, false), `choice` (`options`), `range` (`min`, `max`, `step`, `unit`), `timer` (minutes or null, with `max`), `info` (only read). A null `value`: the unit does not tell it |
| `label` | The word of section 2, from one catalog in the API. The screen prefers its own word when it knows the `id` |
| `place` | `main`, `air`, `comfort`, `time`, `info`: where a control that the screen does not know is drawn |
| `blocked` | Absent when it is accepted now; otherwise the short reason |
| Command | `{"set": {"swingVertical": true}}`. The present fields still work; the same function in both forms is a 400 |
| Everything off | `POST /units/off`, without a body, answers `{"units": [{"id": "u-1", "result": "off"}]}`: `off`, `already`, `offline` or `failed` for each unit. 429 or 502 when the units could not be read, and then nothing was sent |
| Unknown | The screen ignores a `kind` it does not know. The API refuses the whole request for an `id` the unit does not have |

**The present fields stay valid.** `state` and `can` are made from the same controls, with the same names and the same null. `can.fan`
and `state.fan` keep only `auto`, `low`, `medium` and `high`: a finer wind is null there and exact in
`controls`. A range blocked by the mode is null in `can`. `off-timer` stays, and equals `{"set": {"offTimer": 120}}`.

Cooling only, from the profile `air_conditioner1` [read]:

```json
{"id": "u-1", "name": "Sala", "online": true,
 "state": {"power": true, "mode": "cool", "target": 19, "current": 25, "fan": "auto", "offInMinutes": null, "readAt": "2026-12-27T12:00:00Z"},
 "can": {"modes": ["fan", "cool", "dry"], "fan": ["auto", "low", "medium", "high"], "min": 18, "max": 30, "step": 1, "offTimer": false}, "controls": [
  {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": true},
  {"id": "mode", "kind": "choice", "place": "main", "label": "Modo", "value": "cool", "options": [{"id": "cool", "label": "Frio"}, {"id": "dry", "label": "Seco"}, {"id": "fan", "label": "Vento"}]},
  {"id": "target", "kind": "range", "place": "main", "label": "Temperatura", "value": 19, "min": 18, "max": 30, "step": 1, "unit": "C"},
  {"id": "fan", "kind": "choice", "place": "air", "label": "Vento", "value": "auto", "options": [{"id": "auto", "label": "Auto"}, {"id": "breeze", "label": "Leve"}, {"id": "low", "label": "1"}, {"id": "medium", "label": "2"}, {"id": "high", "label": "3"}]}]}
```

Heating too, in dry mode, which has no degrees. No profile with heating was opened, so the values are an example [hypothesis]:

```json
{"id": "u-2", "name": "Quarto", "online": true,
 "state": {"power": true, "mode": "dry", "target": null, "current": 21.5, "fan": "low", "offInMinutes": 90, "readAt": "2026-12-27T12:00:00Z"},
 "can": {"modes": ["cool", "heat", "dry"], "fan": ["low", "high"], "min": null, "max": null, "step": null, "offTimer": true}, "controls": [
  {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": true},
  {"id": "mode", "kind": "choice", "place": "main", "label": "Modo", "value": "dry", "options": [{"id": "cool", "label": "Frio"}, {"id": "heat", "label": "Quente"}, {"id": "dry", "label": "Seco"}]},
  {"id": "target", "kind": "range", "place": "main", "label": "Temperatura", "value": null, "min": 16, "max": 30, "step": 0.5, "unit": "C", "blocked": "Só no Frio e no Quente"},
  {"id": "fan", "kind": "choice", "place": "air", "label": "Vento", "value": "low", "options": [{"id": "low", "label": "1"}, {"id": "high", "label": "2"}]},
  {"id": "swingVertical", "kind": "switch", "place": "air", "label": "Sobe e Desce", "value": false},
  {"id": "offTimer", "kind": "timer", "place": "time", "label": "Desligar em", "value": 90, "max": 1440}]}
```

A cassette of four ways, with the resources that [one report](https://github.com/thinq-connect/pythinqconnect/issues/74) and [another](https://github.com/thinq-connect/pythinqconnect/issues/72) list [read]; the values are an example:

```json
{"id": "u-3", "name": "Loja", "online": true,
 "state": {"power": false, "mode": "cool", "target": 23, "current": 27, "fan": "high", "offInMinutes": null, "readAt": "2026-12-27T12:00:00Z"},
 "can": {"modes": ["cool", "dry"], "fan": ["low", "high"], "min": 18, "max": 30, "step": 1, "offTimer": true}, "controls": [
  {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": false},
  {"id": "mode", "kind": "choice", "place": "main", "label": "Modo", "value": "cool", "options": [{"id": "cool", "label": "Frio"}, {"id": "dry", "label": "Seco"}], "blocked": "Ligue o ar"},
  {"id": "target", "kind": "range", "place": "main", "label": "Temperatura", "value": 23, "min": 18, "max": 30, "step": 1, "unit": "C", "blocked": "Ligue o ar"},
  {"id": "fan", "kind": "choice", "place": "air", "label": "Vento", "value": "high", "options": [{"id": "low", "label": "1"}, {"id": "high", "label": "2"}], "blocked": "Ligue o ar"},
  {"id": "swirl", "kind": "switch", "place": "air", "label": "Vento em Volta", "value": false, "blocked": "Ligue o ar"},
  {"id": "offTimer", "kind": "timer", "place": "time", "label": "Desligar em", "value": null, "max": 1440, "blocked": "Ligue o ar"},
  {"id": "filterLeft", "kind": "info", "place": "info", "label": "Filtro", "value": 67, "unit": "%"},
  {"id": "fault", "kind": "info", "place": "info", "label": "Defeito", "value": false}]}
```

## 8. The first five to build

Each one starts from `develop` after `feature/climate-api` and `feature/climate-web` are in it. Paths are inside the module `Climate` of
the API or `apps/web/src/app/modules/climate/`. Tests come first and are seen failing. Ideas 3, 4 and 7 wait for their decision record.

1. **Send timers and winds as the units accept them (small).** Files: `Infrastructure/ThinqMapping.cs`, `Features/ClimateService.cs` and
   `ThinqMappingTests.cs`. A timer of a full hour goes to the maker with the minutes as zero whenever the profile has a writable
   `relativeMinuteToStop`: without them the maker accepts it and does nothing. Map `NATURE` to `auto`. When the detailed list has neither
   `NATURE` nor `AUTO` and `windStrength` has `AUTO`, send `auto` by `windStrength`. After `POWER_ON`, wait 2 seconds before the next change
   of the same request. Code 1309 on the list of units answers `refused`, not `busy`: it means [a token without permission](https://github.com/thinq-connect/pythinqconnect/issues/24), though
   [one with all of them got it too](https://github.com/thinq-connect/pythinqconnect/issues/70). Tests: change the one that expects `{"relativeHourToStop":2}` alone; add one for each other rule.
   Prove with a real unit: 2 hours, read back, clear, read back. Risk: a unit that counts only hours gets no minutes, because its profile
   has none. Undo: revert.
2. **Describe a unit by its controls (medium).** Files: `ClimateModels.cs`, `ClimateContracts.cs`, `ClimateEndpoints.cs`, `ThinqMapping.cs`,
   `SimulatedClimateProvider.cs`, `contracts/http/`. Each unit gains `controls`, a list of `id`, `kind` (`switch`, `choice`, `range`,
   `timer`, `info`), `place`, `label`, `value`, the limits or options of the kind, and `blocked` with a short reason when it is not accepted
   now. `POST /units/{id}/state` gains `set`, an object from `id` to value. Build `state` and `can` from the controls. Cover the mode,
   degrees, every wind, both swings, the other directions of the air, energy saving, display light, both timers, sleep, filter, humidity,
   dust and `runState`. Tests: the three profiles of Home Assistant give the expected list; an unknown value of the maker appears nowhere;
   an `id` the unit does not have, or a function in both forms, refuses the whole request; without `controls` the answer is the one of
   today. Risk: two forms that disagree, so one source makes both. Undo: remove `controls` and `set`.
3. **Draw any control the unit describes (medium).** Files: new `climate-controls.ts`, `climate.page.html`, `climate-types.ts`,
   `climate-store.ts` and their tests. Draw each entry of `controls` by its `kind`: switch, row of choices, slider, timer, line of text.
   `main` keeps the present dial and buttons, `air` goes below, and the rest goes inside "Mais", which does not exist when empty. A blocked
   control is off and shows its reason. Accept null in `can.min`, `can.max` and `can.step`: the API sends it in a mode without degrees, and
   the types of today forbid it. Tests: a unit that only cools, one that heats, a cassette; an unknown `id` drawn by its `place`; an unknown
   `kind` ignored; keyboard and screen reader for each kind; 360 pixels. Risk: a full screen, so only `main` and `air` are in sight. Undo:
   hide the block; the present rows remain.
4. **Turn the whole home off (small).** Files: `ClimateEndpoints.cs`, `ClimateService.cs`, `ClimateEndpointsTests.cs`, `climate.page.*`. Add
   `POST /units/off`. It reads once, skips the units that are off or offline, and sends the others one by one under the lock of the account.
   It answers `off`, `already`, `offline` or `failed` for each unit. When the maker asks for a pause it stops, and the rest is `failed`. The
   button "Desligar Tudo" appears with two units on or more, asks once, and names those that stayed on. No automatic second try. Tests: all,
   none on, one offline, a pause in the middle, a unit of another account never touched. Risk: part of the home stays on, and the answer
   says which. Undo: remove the route and the button.
5. **Show energy and cost of the month by unit (medium).** Files: new `Features/ClimateEnergy.cs`, one table with its migration,
   `ThinqClimateProvider.cs`, new `climate-energy.ts`, tests. Ask `devices/energy/{id}/profile` once for each unit; without `energyUsage`
   there is no block. At the first reading of a day, ask `usage` with `DAILY`, from the last day kept until yesterday, in one call for each
   unit. Keep Wh by unit and day for 13 months, and erase them with the connection. The person types the price of the kWh; without it, show
   only kWh. Without the permission: "Crie outro token com a permissão de consumo". Tests: a gap of three days, a month that changes, a
   repeated day, the maker offline, another account. Prove with the total of the month in the app of the maker. Risk: a sum that differs
   from the bill, so it says "estimativa". Undo: remove the route; the table stays unused.

## Hypotheses

| Hypothesis | Test |
|---|---|
| `NATURE` and `AUTO` are the same on a wall unit | Send each one, then look at the word in the app of the maker |
| `usedTime` of the filter may be the time left, as [one project saw inside the unit](https://github.com/anszom/rethink/tree/188822c373ba319789416618ec2be0c0adba0203/cloud/devices/ac) | Compare with the app twice, after 10 hours of use |
| A `DAILY` interval gives one line for each day; the test of one day has hours in the date | Ask for seven days at 6, 9 and 12 hours: count the lines, and see when [yesterday](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/lg_thinq.markdown) appears |
| A timer set in the unit works with its Wi-Fi off | Set 10 minutes, turn the router off, wait |
| Heat and cool at once in a multi-split are refused | Ask for both in two rooms, and read the code |
