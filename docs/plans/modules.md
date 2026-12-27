# Modules: what to improve next

Covers the home, shopping, training, videos and settings screens, with devices and landing read beside them. It ranks what
is worth building so that each item can be built alone. Sources were opened on 2026-12-27. **Measured** means run on this
repository or on a clean install that day; **read** means taken from the code; **hypothesis** means not proven, with the
test that would prove it. No real device was used.

## Today

1. **Home** (`home/home-page.ts`, `core/modules/module-registry.ts`): greeting, PC state and one card per module, which the
   person reorders. A card shows an icon and a title, never the state of its module. Five planned modules have no screen.
2. **Climate, lamps and fans:** nothing in the code. Issue 1271 plans a Wi-Fi board that learns a remote and dials out.
3. **Shopping** (`shopping/`): shared list and market mode, local first. One field takes name, quantity and price. History
   opens a past purchase but cannot reuse it. The last price is asked of the server, one request per product.
4. **Training** (`training/`): plan, live session, rest timer, records, load suggestion, body, food diary and export.
5. **Videos** (`videos/`): links kept only on the device, with a decision, a use and clips for each one.
6. **Settings** (`settings/`): grouped list with a search over screens and options, theme, people, security, system.
7. **Devices** (`devices/`): pairing, version, log, update and restart of each PC. **Landing:** scenes for TV, PC, training.

### Numbers

| What | Result | How |
|---|---|---|
| Requests to show the last price in a purchase of 30 products | 30, and no price without a connection | Measured: `LastPrices.refresh` with a counting fake |
| Finding the same prices in the local copy: 150 products, 3,150 lines, about two years | median 0.23 ms, worst of 50 runs 1.5 ms | Measured in the unit test runner on a cloud machine, not a phone |
| Page code, raw / compressed | home 42.3 / 11.8 kB, market 28.7 / 7.9, history 8.7 / 2.8, food diary 35.6 / 8.6, videos 61.6 / 17.9, settings 19.7 / 6.1 | Measured: production build |
| Installed size on Python 3.14, with dependencies | `msmart-ng` 17 MB, `midea-local` 29, `thinqconnect` 42 | Measured: clean environments; all three install |
| Installed size of `@matter/main` 0.18.2 | 156 MB | Measured: clean `npm install` |

### Already there: do not propose again

- Training: warm-up, failure and drop sets, supersets, effort, double progression with a load step per exercise, swap of an
  exercise, one-rep-max, volume per muscle, JSON and CSV export, reminder of the rest on a locked Android phone.
- Shopping: aisle grouping, suggestions while typing, budget, promotions, "take 3 pay 2", invite by QR code, offline queue.
- Settings: search by everyday words that opens the screen at the right option.
- All modules: the app already asks the browser for durable storage (`core/pwa/pwa-update.service.ts`).

### There, and not needed

- **Video player:** the page gives it only the address of the link (`video-inbox.page.html`), never a file or a transcript.
  Playback, speed, frame steps and marking a clip cannot be reached, and "Preview" ends in the same link as "Open".
- **Video status chip:** `status` has a single value, `link_only`, so the chip says the same on every card.
- **Last price route:** the server also returns the store and the day; the screen drops both.

## What the sources say

### Air conditioners

**Infrared.** The remote is one-way. The infrared climate component of ESPHome
[cannot read the actual state and assumes the last one requested](https://raw.githubusercontent.com/esphome/esphome-docs/current/src/content/docs/components/climate/climate_ir.mdx).
The common model of IRremoteESP8266 2.9.0 holds
[power, mode, degrees, fan and swing in one state](https://raw.githubusercontent.com/crankyoldgit/IRremoteESP8266/master/src/IRsend.h)
that is sent as a whole. So a learned press is not "temperature up": it is a complete state such as "cool, 23 degrees, low
fan". States run from [24 bits to 53 bytes](https://raw.githubusercontent.com/crankyoldgit/IRremoteESP8266/master/src/IRremoteESP8266.h);
53 bytes need about 850 on/off times, far more than a lamp button. Espressif's own
[infrared example](https://github.com/espressif/esp-idf/blob/master/examples/peripherals/rmt/ir_nec_transceiver/README.md)
receives and sends with one LED and one receiver module, under the Apache-2.0 license of
[ESP-IDF](https://github.com/espressif/esp-idf). Home Assistant added a common
[infrared layer](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/infrared.markdown)
in 2026.4, with separate emitters and receivers.

**Infrared from the phone.** Android has
[`ConsumerIrManager`](https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/master/core/java/android/hardware/ConsumerIrManager.java):
it says whether the phone has an emitter and sends patterns shorter than 2 seconds. It has no receiver, so it cannot learn.

**Local network.** [`msmart-ng`](https://github.com/mill1000/midea-msmart) (MIT, 2026.11.1 of
[November 2026](https://pypi.org/project/msmart-ng/)) controls M-Smart air conditioners without internet. Newer units (V3)
need a token and a key, fetched once from the maker's cloud; after that "no further cloud connection is required".
[`midea-local`](https://github.com/midea-lan/midea-local) (MIT, 15.6.0) covers more appliances of the same family.

**Official cloud.** [`thinqconnect`](https://github.com/thinq-connect/pythinqconnect) (Apache-2.0, 1.0.15) is the public SDK
of ThinQ Connect. The owner creates a personal token on the maker's site and
[chooses its scopes](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/lg_thinq.markdown).
Older units report their state only every 5 minutes, and too many calls are refused for a while.

**Matter.** A room air conditioner is device type
[0x0072, with On/Off and Thermostat mandatory and Fan Control optional](https://raw.githubusercontent.com/project-chip/connectedhomeip/master/data_model/1.4/device_types/RoomAirConditioner.xml).
[matter.js](https://github.com/matter-js/matter.js) (Apache-2.0) follows
[Matter 1.6.1 since 0.18](https://raw.githubusercontent.com/matter-js/matter.js/main/docs/MATTER_COMPATIBILITY.md). A device
can stay in its current app and be [shared with a second controller](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/matter.markdown),
which needs local IPv6 multicast.

**Which path for a given unit.** Look at the unit before choosing; the first line that applies wins.

| The unit has | Path | Needs at home |
|---|---|---|
| The Matter mark | 12 | The PC on |
| An M-Smart app | 10 | The PC on |
| A ThinQ app | 11 | Internet; the PC on |
| Only the remote | 3, or 7 if the phone has an emitter | The board, or the phone in the room |

Path 3 also serves any unit above, because all of them come with a remote, and it is the only one that works with the PC off
and the phone away. That is why it comes first.

### Other modules

- **Shopping:** [Grocy](https://github.com/grocy/grocy/releases) keeps a price history per product with a trend line.
  [KitchenOwl](https://github.com/TomBursch/kitchenowl) is close to what exists here: a shared list with partial offline use.
- **Training:** [Liftosaur](https://github.com/astashov/liftosaur) shows the plates per side beside each weight and sets
  warm-ups as a percentage of the first working set. [wger](https://github.com/wger-project/wger) has progression rules, as
  this app does.
- **Food:** the [Open Food Facts API](https://raw.githubusercontent.com/openfoodfacts/openfoodfacts-server/main/docs/api/index.md)
  allows 15 product reads a minute per address, more than the 10 searches, and needs no account to read.
- **Videos:** browsers evict an origin
  [as a whole, never in part](https://raw.githubusercontent.com/mdn/content/main/files/en-us/web/api/storage_api/storage_quotas_and_eviction_criteria/index.md),
  and a request for durable storage [may be denied](https://raw.githubusercontent.com/mdn/content/main/files/en-us/web/api/storagemanager/persist/index.md).
- **Home:** the [tile card](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_dashboards/tile.markdown)
  of Home Assistant shows the state of a thing where it is opened.

## Improvements

Benefit is a judgement from 1 to 5. Size: small (one area) counts 1, medium (two areas) 2, large (three areas or
a real device) 4. The order is benefit divided by size; ties go to the item with less risk. Web paths start at
`apps/web/src/app/modules/`.

| # | Improvement and benefit | Evidence | Files | Size | Risk | Undo | Proof |
|---|---|---|---|---|---|---|---|
| 1 | **Last price from the device, with store and day.** Compare prices at the shelf without signal (4) | 30 requests for 30 products; the local copy has it all; Grocy | `shopping/shopping-last-prices.ts`, `shopping-model.ts`, `shopping-market.page.ts` | Small | Local and server rule differ: copy the server filter | Revert; the route stays | Unit test: no request, price shown offline |
| 2 | **Buy again.** A past purchase returns to the list in one tap instead of typing each item (3) | History only opens; `addToList` already avoids duplicates | `shopping/shopping-history.page.ts`, `shopping-actions.ts` | Small | List grows by mistake: say how many entered and offer undo | Revert | Unit and end-to-end test |
| 3 | **Climate states in the appliance contract.** Air conditioners work on the board of issue 1271 with no new hardware (5) | A press carries the whole state; up to 53 bytes | `contracts/agent/`, `adr/`, a new API module | Medium | Shown state may be wrong: call it "last sent" | Off by default; remove the types | Contract examples and a simulated board |
| 4 | **Food by barcode number.** The exact product instead of a search by name (2) | The API route exists and no screen calls it | `training/foods/food-search.ts`, `training/data/foods/food-api.ts`, `food-repository.ts` | Small | Unknown product: keep the search by name | Revert | Unit test for 200, 404, 429 and offline |
| 5 | **Whole copy of the video inbox.** Links survive a lost phone or cleared browser (2) | The copy of today has decisions only and restores nothing if the links are gone | `videos/video-inbox.service.ts`, `video-inbox.page.ts` | Small | A bad file: check every field, add and never delete | Revert; the text copy stays | Round trip into an empty database |
| 6 | **Warm-up steps and plates per side.** No arithmetic between sets (2) | Liftosaur; neither exists here | New `training/domain/session/plates.ts`; `training/today/live-session.*` | Small | Bars differ: the person sets bar and plates | Revert; nothing stored on the server | Unit test with exact and impossible loads |
| 7 | **Infrared from the Android phone.** Control in the room with no board (3) | `ConsumerIrManager`; hypothesis: the phone has an emitter | `apps/mobile/android/`, `core/native/native-plugins.ts` | Medium | Few phones have it: hide it when `hasIrEmitter()` is false | Remove the plugin | Print `hasIrEmitter()`, then one learned code on a unit |
| 8 | **One line of state on each home card**, such as "4 to buy" (3) | Tile card; the shopping hub already computes the count | `home/home-page.*`, `core/modules/`, each module | Medium | Old number: show nothing after a day; one small key per account, erased by "Leave" | Revert | Test that home opens no module database |
| 9 | **Order of aisles chosen by the person** (1) | The order is fixed in `categoryOrder` | `shopping/shopping-categories.ts`, `shopping-model.ts` | Small | Two phones differ: keep it per device at first | Clear the preference | Unit test of the order |
| 10 | **M-Smart units over the local network.** Real state, temperature and energy (4) | `msmart-ng`: MIT, current, installs on 3.14 | `apps/agent/`, `contracts/agent/`, API and web of 3 | Large | The one cloud step: only when the owner asks, or paste token and key; keep both in the system vault | Setting off by default | Fake unit in tests, then one real unit with the internet cut |
| 11 | **ThinQ Connect units.** Real state through the official API (4) | `thinqconnect`: Apache-2.0, current | As 10 | Large | The token controls the unit: keep it in the vault of the PC, never in the API; slow state on older units | Owner deletes the token; setting off | Recorded replies, then one real unit |
| 12 | **Matter units.** One local path for many makers (4) | Device type 0x0072; matter.js | As 10, plus a Node process | Large | 156 MB and a second runtime; wait for a unit with the mark | Remove the process and the shared access in the unit | Virtual device of matter.js, with no listening control port |

### Hypotheses to settle before 3, 7, 10, 11 and 12

- **The remote of the unit is infrared and sends the whole state.** Record "23 degrees" twice, once coming from 22 and once from
  24. Equal codes prove it. If they differ, look for a clock or a checksum inside the state.
- **A learned state works from the shelf where the board will be.** Ten sends from there, ten beeps of the unit.
- **The phone has an emitter.** `adb shell pm list features | grep consumerir`.
- **A V3 unit keeps working with no internet.** Block the unit in the router, restart it and run `msmart-ng query` with its token.
- **The local network carries what Matter needs.** From the PC, find a paired unit by its `_matter._tcp` name over IPv6.

## Looked at and refused

| What | Why |
|---|---|
| Live camera for barcodes | The site forbids the camera (`camera=()` in `SecurityHeaders.cs`) and the gain is small. The number under the bars is enough |
| Barcode reader in WebAssembly | WebAssembly [is blocked](https://raw.githubusercontent.com/mdn/content/main/files/en-us/web/http/reference/headers/content-security-policy/script-src/index.md) unless the script policy is loosened |
| `greeclimate`, `pydaikin` and `python-kasa` | [GPL-3.0](https://pypi.org/project/greeclimate/) [in](https://pypi.org/project/pydaikin/) [all three](https://pypi.org/project/python-kasa/), which conflicts with the proprietary license here |
| ESPHome firmware on the board | Its C++ part is [GPL-3.0](https://raw.githubusercontent.com/esphome/esphome/dev/LICENSE) |
| IRremoteESP8266 inside the firmware | LGPL-2.1 asks that the user [can relink the program](https://raw.githubusercontent.com/crankyoldgit/IRremoteESP8266/master/LICENSE.txt). Learned codes do not need it |
| `python-matter-server` | [Archived in June 2026](https://github.com/home-assistant-libs/python-matter-server) |
| `matterjs-server` as it comes | It [listens on every interface](https://raw.githubusercontent.com/matter-js/matterjs-server/main/docs/cli.md) and leaves access control to the operator. Item 12 uses the library without that server |
| `broadlink` library | Last release in [April 2024](https://pypi.org/project/broadlink/) |
| SmartThings units, for now | The setup [creates an app on the owner's account](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/smartthings.markdown), a wider access than one unit needs. Look again if such a unit appears |
| Temperature up and down keys for a learned remote | Each press is a whole state, so the app would invent states it never learned |
| Schedules for climate in the first version | With a one-way remote nobody knows whether it obeyed. First the owner presses, then schedules |
| Guessing what ran out at home | Hypothesis: purchases are regular enough. Count, in the local copy, products bought three times or more at similar intervals, then decide |
| Titles and covers of saved videos fetched from the platforms | It would tell a third party what the person saves |
| Push notices | Useful only with a clear event, and none of the improvements above needs one |

## The first three to build

Each request stands alone. The rules of the repository apply: test first, one subject per pull request, no text on screen
outside the translation marks.

### A. Show the last price without a connection

In Shopping, an open purchase shows "before R$ 5.49" beside each product. Today `LastPrices` in
`apps/web/src/app/modules/shopping/shopping-last-prices.ts` asks the server once per product, so 30 products cost 30 requests
and nothing shows without a signal. The device already holds every purchase of the group.

Build a pure function in `shopping-model.ts` that takes the snapshot and returns, per product, the last price paid, the store
and the day. Use the rule of `LastPriceAsync` in `ShoppingReads.cs`: closed purchase, not deleted, with a closing date; line
picked, not deleted, with a price; latest closing date wins. Read it once per change of the snapshot, not once per row. Show the
store and the day in the sheet of the item, and keep the row as short as it is. Remove the request from the web app. Leave the API
route, because installed versions still call it.

Done when: a test with a transport that always fails still shows the price; a test for each condition of the rule fails without
it; two purchases on the same day give a stable answer; opening the market makes no call to `last-price`.

### B. Put a past purchase back on the list

In Shopping, the history (`shopping-history.page.ts`) opens a past purchase and lists its items. Add one button inside the opened
purchase, "Put on the List", that adds its picked items to the list of the group.

Use `addToList` of `shopping-actions.ts`, which finds the product by name and creates no duplicate. An item already on the list as
needed keeps its quantity. The others get the quantity of that purchase; weighed products (`kg`) get no quantity. After
the tap, say how many items entered and how many were already there, and offer "Undo", which removes only the ones that entered.
Block a second tap while the first is running. It works without a connection, through the same queue as the other writes.

Done when: tests cover an empty list, a list with part of the items, a weighed product, a double tap and undo; an end-to-end test
does it offline, reconnects and finds each item once.

### C. Let the appliance contract carry air conditioner states

Issue 1271 plans a Wi-Fi board that learns the codes of a remote, repeats them and dials out to the API. An air conditioner
remote differs from a lamp remote: each press sends the complete state, not a step. Settle this in the decision record and
the message contracts, before any firmware exists.

Write the decision record and the schemas, with valid and invalid examples, in `contracts/agent/`. A learned code has an opaque
id, a carrier frequency and a list of on/off times in microseconds, with at most 1,024 times and less than 2 seconds in total. A
code has a kind: `button`, or `climate` with power, mode, whole degrees and fan, all typed by the person who recorded it. Sending a
climate state names one learned code; the API never builds a code. The board answers `sent`, never `on` or `off`, and the API
keeps "last sent" with its time. A send to an offline board is refused and is not queued.

Then add the API module, off by default: with it off every route answers 404. Each send needs a signed-in account with the
permission of the module and a home that owns the board. The board keeps the pairing and the outgoing encrypted channel that
issue 1271 describes. There is no schedule, no automatic send and no open port.

Done when: `node contracts/scripts/validate.mjs` accepts the valid examples and refuses a code that is too long, one of 2 seconds
and a climate code without degrees in cooling mode; a simulated board gets one send exactly once; an account of another home gets
the same answer as for a board that does not exist; an offline board gives a refusal and receives nothing after it returns.
