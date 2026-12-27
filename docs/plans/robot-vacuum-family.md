# The robot vacuum by the PC, for its holder and the family

A plan, with no product code. It turns request 3 of [robot-vacuum.md](robot-vacuum.md) into nine requests that one person can build
without another question. The decision, and what was refused, is in [ADR 0059](../../adr/0059-aspirador-pelo-agente.md); the ADR wins if
they differ. Code was read on `develop` on 27 December 2026. No robot, PC or cloud of a maker was used, and sizes are estimates of
lines written by hand, without tests and generated files.

Short paths: `api/` is `apps/api/src/Modules/`, `agent/` is `apps/agent/src/uniover_agent/`, `web/` is `apps/web/src/app/`, `phone/` is
`apps/mobile/android/app/src/main/java/br/uniover/app/`.

## The answer in short

1. **The key goes from the phone to the PC through the API, sealed to a key that the PC makes for that one delivery.** The person types
   on the phone, in a window of the app and not of the page, a code that the PC shows.
2. **The agent speaks to the robot with messages of our own.** The phone does it in 226 lines (`phone/vacuum/tuya/TuyaSession.java`,
   `TuyaFrame.java`, `TuyaCipher.java`), and `apps/agent/tools/probe_tuya.py` already reads the announcements in Python.
3. **The first useful delivery is requests 1 to 7:** the holder commands the robot away from home and from an iPhone. Requests 8 and 9
   give it to the family and change nothing in the agent.

## What the code says today

| Fact | Where |
|---|---|
| The phone keeps the key, the id at the maker, the product, the version and the address of a robot, encrypted. No answer has them | `phone/tv/core/PairedTvs.java`, `phone/vacuum/UniOverVacuum.java` |
| The plugin tells one robot from another by a hash for each account, `accountHash` | `phone/tv/core/UnitsPlugin.java` |
| A command goes once: it reads, sends and reads again. `unreachable` and `not_paired` mean that nothing was sent | `phone/vacuum/VacuumFamily.java`, `TuyaFamily.command` |
| A key that a robot refused is not tried again by itself: many wrong ones may lock the robot | `TuyaFamily.refused` |
| Only version 3.3 and one product, `kljjvealoaepeysi`, are controlled | `TuyaFamily.SPOKEN`, `TuyaProfile.BY_PRODUCT` |
| The vault of the agent has `get`, `set` and `delete`, and no list | `agent/adapters/secret_store_keyring.py` |
| The direct channel is opened by the page and signalled by the API | `web/core/direct/`, `agent/adapters/pc_direct_aiortc.py` |
| The same message id does not run twice in two minutes, for every type that is not `pc.*` | `agent/core/command_repeats.py` |
| **`agent_offline` has two meanings:** nothing was sent, or the connection fell while the answer was awaited | `AgentGateway.RequestAsync` in `api/Devices/UniOver.Modules.Devices/Features/Agents/` |
| A capability goes in the `hello` only after the API lists it | `API_LISTED_CAPABILITIES` in `agent/composition/connection_capabilities.py`; `AgentFeatures` in `GetModuleInfo.cs` of Devices |
| A refused credential stops the agent, and the token stays in the vault | `agent/core/connection.py` |
| The installer makes a firewall rule for UDP that enters to the Python of the agent, from the local network | `apps/agent/tools/install-windows.ps1` |
| A module is shared only with its line in `FamilyRules.Scopes` and an `IShareableThings`. None is registered yet | `api/Identity/UniOver.Modules.Identity/Domain/FamilyRules.cs` |
| A module of units of a person, off by default, with its permission and the cleaning of a removed account | `api/Climate/`, `ClimateAccountListener` |

The web module of the robot, `web/modules/vacuum/`, and the routes that write a share are in open changes, not on `develop`.

## The delivery of the key

```text
 page                  API                    agent                     PC screen
  | carriers (POST)     |                       |                          |
  |-------------------->| vacuum.key.begin.v1   |                          |
  |                     |---------------------->| new P-256 pair, 5 min    |
  |                     | vacuum.key.offer.v1   |------------------------->| the code
  |<--------------------|<----------------------|                          |
  | plugin.giveKey: native window, the person types the code, the app seals
  | key (PUT)           | vacuum.key.put.v1     |                          |
  |-------------------->|---------------------->| opens, reads the robot,  |
  |<--------------------|<----------------------| keeps, closes the window |
```

- **The five values.** `uniover-vacuum-key-v1`, the agent id, the robot id of the API, the delivery id and the public key (base64 of
  the 65-byte point), joined by `\n`. The code is the first 80 bits of their SHA-256; the same text is the `info` of HKDF and the
  associated data of AES-GCM.
- **The sealed text** is `ephemeral public key | nonce of 12 bytes | ciphertext and tag`, in base64. Inside: JSON with `key`, `device`,
  `product`, `version` and `address`. All of it exists in Android 8 (`minSdkVersion` 26) and in the `cryptography` of the agent.
- **In the vault:** `vacuum:<robot id>` with that JSON and the agent id, and `vacuum-robots` with the list of ids, because the vault
  cannot list. The list is written before the entry and erased after it, so no key is left without a line. At most 8 robots.
- **One delivery at a time** for each PC. A second one is refused with `busy`, so nobody fills the screen of the PC with windows.

## The messages

All in `contracts/agent/messages/`, with closed bodies. The capability is `vacuum.v1`.

| Type | Way | Body |
|---|---|---|
| `vacuum.key.begin.v1` | API to agent | `transferId`, `robotId`, `name` (shown in the window) |
| `vacuum.key.offer.v1` | Agent to API | `transferId`, `publicKey`; before the `command.result.v1` |
| `vacuum.key.put.v1` | API to agent | `transferId`, `robotId`, `sealed` (up to 2,048 characters) |
| `vacuum.keep.v1` | API to agent | `robotIds`: every robot this PC may keep. The agent erases the others |
| `vacuum.read.v1` | API to agent | `robotId` |
| `vacuum.command.v1` | API to agent | `robotId`, `control`, `value` (absent in an action) |
| `vacuum.state.v1` | Agent to API | `robotId`, `controls` as the plugin gives them; `correlationId` of the request, before its `command.result.v1` |

`error.code` of the result: `busy`, `expired`, `no_screen`, `sealed_invalid`, `unreachable`, `not_paired`, `not_known`, `unknown_robot`,
`invalid`, `failed`, `uncertain`. The `message` is a fixed sentence for each code, never the text of an exception.

## The routes, in `/api/v1/vacuum`

| Route | Who | Answer |
|---|---|---|
| `GET /robots` | Account with the module | `id`, `name`, `owned`, `until`, `sharedBy`; with `owned`, also `hash` and `carriers` (`agentId`, `name`, `since`, `state`: `waiting`, `ready`, `key_changed`, `removing`) |
| `POST /robots` with `name`, `hash` | Permission stored in the account | The known robot when the hash repeats |
| `PATCH`, `DELETE /robots/{id}` | Holder | 204; removing takes the key from every PC |
| `POST /robots/{id}/carriers` with `agentId` | Holder, with a PC that the account paired | `transferId`, `publicKey` |
| `PUT /robots/{id}/carriers/{agentId}/key` with `transferId`, `sealed` | Holder | 204 |
| `DELETE /robots/{id}/carriers/{agentId}` | Holder | 204; the row stays `removing` until the PC confirms |
| `GET /robots/{id}/state` | Holder and who received it | `controls` |
| `POST /robots/{id}/commands` with `control`, `value` | Holder and who received it | `outcome`: `done` with `controls`, or `uncertain` |

A robot of another account, one that ended and one that does not exist answer the same 404. The other refusals have the code of the agent.

**The PC of a command** is the oldest `ready` one that is connected, chosen once. The module reads `IAgentPresenceReader` first:

| What happens | Answer | Sent? |
|---|---|---|
| No `ready` PC is connected | `agent_offline`, at once, without calling the gateway | No |
| The PC is connected without `vacuum.v1` | `agent_outdated` | No |
| The gateway says `agent_stalled` | `agent_stalled` | No |
| The gateway says `agent_offline` or `agent_timeout`, or the agent says `agent_stopping` or `uncertain` | `uncertain` in a command; the code itself in a reading | Perhaps |
| The agent says `unreachable`, `not_paired`, `busy`, `not_known`, `invalid` | The same code | No |

`AgentDelivery.Immediate`, and 20 seconds for the answer: the agent takes at most 12 (connect, read, send, read, 3 seconds each).

## The requests

| # | Request | Lines | Waits for | Goes out with |
|---|---|---|---|---|
| 1 | Contract: messages, table of products, vectors | 450 | - | **A version of the agent** |
| 2 | API: the module, its permission and its robots | 750 | - | The API |
| 3 | API: the key and the commands through the PC | 600 | 1, 2 | The API |
| 4 | Agent: speak to the robot | 400 | 1 | **A version of the agent** |
| 5 | Agent: receive, keep and erase the key; answer | 500 | 3, 4 | **A version of the agent** |
| 6 | App: seal the key | 300 | 1 | A version of the app |
| 7 | Screen of the holder | 550 | 3, 6, the web module of the robot | The web |
| 8 | API: give it to the family | 120 | 3, the routes of the family | The API |
| 9 | Screen of who receives | 150 | 7, 8 | The web |

**At the same time:** 1 with 2; then 3, 4 and 6; then 5 with 7 or 8. **Never at the same time,** because they touch the same files:

- 2, 3 and 8: `api/Vacuum/`, `contracts/http/openapi.json` and `web/core/api/generated/schema.ts`.
- 4 and 5: `agent/adapters/vacuum_tuya.py`. 7 and 9: `web/modules/vacuum/`.
- 2 and 8 with any change that adds a permission: the migration of Identity and `FamilyRules.cs`.

### 1. Contract. Marked: version of the agent

- **Areas:** `contracts/agent/messages/vacuum.*`, `agent.hello.v1.schema.json` (`vacuum.v1` in the list), `asyncapi.yaml`, `examples/`,
  `contracts/README.md`; new `contracts/vacuum/products.json` and `contracts/vacuum/seal.v1.json`; the generated files of the three
  languages; `phone` only in a test, `TuyaProfileTest.java`.
- **What:** the seven schemas. `products.json` is the table of `TuyaProfile.java`, with its notice. `seal.v1.json` has made-up keys, a
  sealed text and its code, for the phone and the agent.
- **Fail first:** `npm --prefix contracts run validate` with examples that must be refused: a state with a field `key`, one with
  `device`, a command without `control`. `TuyaProfileTest`: the table of the phone is the one of the contract.
- **Undo:** revert. No agent declares the capability yet.
- **Prove:** `npm --prefix contracts run check` finds no difference.

### 2. API: the module and its robots

- **Areas:** new `api/Vacuum/` (module and contracts) and its tests; `Program.cs` and `UniOver.slnx`;
  `Identity.Contracts/VacuumAccess.cs`, `PermissionCatalog.cs`, `ClimateAccessHandler.cs` (serves both permissions, with another name),
  one migration of Identity for `module:vacuum`; `web/modules/settings/audit-labels.ts`; the generated HTTP client.
- **What:** `vacuum.robots` (`id`, `owner_id`, `name`, `hash`, `created_at`; unique `owner_id` and `hash`) and the first four routes of
  the table, without the PCs. `Modules:Vacuum:Enabled` is false: every route is 404. Connecting asks `HasOwnAsync`. The removal of an
  account erases its robots, as `ClimateAccountListener`. The trail has the robot added, renamed and removed, by id.
- **Fail first:** off, every route is 404; the same hash twice is one robot; the robot of another account is 404 in each route;
  pausing the account erases nothing and removing it erases everything; `RouteGuardTests` names the permission of each route.
- **Undo:** `Modules__Vacuum__Enabled=false`. The migration only adds a word to a list and a schema.
- **Prove:** two accounts on a local API; the second one never sees the first robot.

### 3. API: the key and the commands through the PC

- **Areas:** `api/Vacuum/`; `GetModuleInfo.cs` of Devices (`vacuum.v1` in `AgentFeatures`); `web/modules/settings/audit-labels.ts`; the
  generated HTTP client.
- **What:** `vacuum.carriers` (`robot_id`, `agent_slug`, `since`, `state`), the other routes, and the table of answers above. The PC
  comes from `IAgentDirectory.ListActivePairedByAsync`. An `IAgentPresenceListener` queues `vacuum.keep.v1` at each `hello` that brings
  `vacuum.v1`, an empty list included; `waiting` robots are in it, and `removing` ones leave the table when it is confirmed.
  `AgentRevoked` erases the rows of that PC. Commands enter the trail with the account, the control and the outcome; the sealed text
  is in no table and no log. Commands use `RequireIdempotency` and the limit `RateLimitPolicies.Commands`.
- **Fail first,** with a false agent: a shared PC is 404; an agent without `vacuum.v1` answers `agent_outdated` and nothing is sent;
  each line of the table of answers, above all the connection that falls after the sending, which is `uncertain`; no second PC is tried;
  a PC that was off erases at its next `hello`; a sealed text with a mark in it is in no log line, row or answer.
- **Undo:** the module off. Keys already given stay in the vaults: take them away first.
- **Prove:** the integration tests, and a local API with the agent of request 5.

### 4. Agent: speak to the robot. Marked: version of the agent

- **Areas:** new `agent/core/vacuum.py` (profile, controls), `agent/ports/vacuum.py`, `agent/adapters/vacuum_tuya.py`,
  `agent/adapters/vacuum_products.json` (copy of the contract); `apps/agent/tools/probe_tuya.py`, which starts to import the opening of
  the announcements from the adapter; `assets-third-party/tinytuya/NOTICE` and `tuya-local/NOTICE`; tests.
- **What:** version 3.3 over `asyncio`: read, and a command that reads, sends once and reads again. Rules of the phone kept: no profile,
  no connection; one connection for each request; a refused key is not tried again at that address; only private addresses of the
  networks of the PC. When the kept address fails **before the sending**, a reading, and never a command, listens to the announcements
  for up to 20 seconds and tries the new address once. No new dependency: `uv.lock` does not change.
- **The library, compared:** `tinytuya` 1.22.0 is MIT, 179,744 bytes, and requires `requests` (already here, by `samsungtvws`),
  `cryptography` (here) and `colorama` (here only for tests). Its sockets block, so it needs a thread, and by default it sends again
  what had no answer.
- **Fail first,** with a false robot on a local port: another key; a late answer; a report that is not the answer; silence after the
  sending is `uncertain` and the false robot counted one command; an unknown product receives no byte; the copy of the table is the
  contract; `lint-imports`.
- **Undo:** revert. Nothing calls it before request 5.
- **Prove:** the tests of `probe_tuya.py` pass unchanged. With the robot: read, start, pause and dock from a PC.

### 5. Agent: the key and the answers. Marked: version of the agent

- **Areas:** new `agent/core/vacuum_keys.py`, `agent/adapters/vacuum_seal.py`, `agent/composition/vacuum.py`;
  `connection_capabilities.py`, `connection_handlers.py` and `connection.py` in `agent/composition/`; `apps/agent/README.md`; tests.
- **What:** the handlers of the five messages that arrive, one task at a time for each robot (`busy` for the second), out of the lane of
  the TV. The window uses `agent/adapters/pc_dialog.py`: name of the robot, code, time left and "Cancelar"; without a desktop,
  `no_screen`. `known_secrets` starts to include the keys. Everything is erased when the credential is refused, and at the start when the
  entry has another agent id. `vacuum_control = false` in `agent.toml` turns it off: the capability is not declared.
- **Fail first:** the vectors of `seal.v1.json`; a sealed text of another delivery, PC or robot is refused; the second use of a delivery
  and one after 5 minutes are refused; a robot that does not answer leaves nothing in the vault; a list without a robot erases it, and a
  vault that fails between the two writes leaves no key without its line; with a made-up key, no line at level `DEBUG`, diagnostic, log
  sent to the API or `error.message` has it; an API that does not list `vacuum.v1` gets the `hello` of today.
- **Undo:** `vacuum_control = false`, or the previous version, which does not read the entries. Take the keys away in the app first.
- **Prove:** on a Windows PC, give, command, take away, and see the entry leave the Credential Manager. Then with the PC off.

### 6. App: seal the key

- **Areas:** `phone/vacuum/UniOverVacuum.java` (`VERSION` 3), `VacuumUnits.java`, `VacuumFamily.java`, `tuya/TuyaFamily.java`, new
  `phone/vacuum/KeySeal.java` and `KeyWindow.java`; `res/values/strings.xml`; tests.
- **What:** `giveKey({ id, robotId, agentId, transferId, publicKey })` answers `{ sealed }`. It shows a native `AlertDialog`, as
  `UniOverTv` does, with one field: "Digite o código que aparece na tela do seu PC." Case and hyphens do not matter, `O` is `0`, `I` and
  `L` are `1`. A wrong code says so; the fifth ends with `code_refused`. Leaving the app cancels it.
- **Fail first:** the vectors of `seal.v1.json`; another public key with the code of the first is refused and nothing is sealed; a point
  that is not on the curve is refused; the answer has only `sealed`; no refusal carries the key; the page cannot fill the field.
- **Undo:** the page does not offer it when `info().version` is below 3.
- **Prove:** on a phone, with the agent of request 5: the right code gives, and the code of another delivery does not.

### 7. Screen of the holder

- **Areas:** `web/modules/vacuum/`, `web/core/native/native-plugins.ts`, `web/core/modules/module-registry.ts`,
  `apps/web/e2e/vacuum*.ts`.
- **What:** in the menu of the robot, "Usar pelo PC": the PCs of the account, "Com a chave desde", "Tirar do PC", and "A chave mudou.
  Entregue de novo." The robots of the phone and of the API are one line when the hash is the same. The module also opens without the
  plugin when `GET /robots` has one.
- **The way of a command** is decided when the page reads: the phone if it answers, the PC if not. One press uses that way only. A
  failure that sent nothing changes the way of the **next** press; `uncertain` shows "O robô não confirmou" and "Ler de Novo".
- **Words:** "O PC está desligado.", "Atualize o UniOver no PC.", "Será apagada quando o PC ligar.", "Se este PC foi perdido ou vendido,
  pareie o robô de novo no app do fabricante."
- **Fail first:** a press sends one request, by one way, in each case; `uncertain` sends nothing more; the sealed text is not in the
  address, in storage or in the telemetry; without the plugin, connecting and giving are not offered; every width from 360 px.
- **Undo:** revert; the control by the phone does not depend on it.
- **Prove:** away from home with the PC on, then off; at home with every PC off.

### 8. API: give it to the family

- **Areas:** `api/Vacuum/`; `FamilyRules.cs` (`module:vacuum` with `ShareScopes.Use`); the generated HTTP client.
- **What:** `IShareableThings` with the robots of the account. `IFamilyAccess.ReceivedAsync` in the one place that finds a robot; the
  module confirms that it still belongs to the holder. `until` and `sharedBy` in the list. `Modules:Vacuum:Family=false` stops asking.
- **Fail first:** who received commands through the PC of the holder, and gets 404 in each route of the holder; at `until` minus one
  second it works and at `until` it is 404; no answer has `hash`, `carriers`, a PC, a key or an id of the maker; receiving the robot
  does not give the PC; what was received is not given again; with the PC off the answer comes at once.
- **Undo:** `Modules__Vacuum__Family=false`.
- **Prove:** a second account, away from home.

### 9. Screen of who receives

- **Areas:** `web/modules/vacuum/`, and the entry "Compartilhar" when the screens of [family.md](family.md) exist.
- **What:** the same page with the `controls`, "Até domingo, 23h59" under the name, and no menu of the holder.
- **Fail first:** nothing of the holder is drawn; the end closes the page with "Seu acesso acabou."; `/robots` empty hides the module.
- **Undo:** revert.
- **Prove:** the second account on an iPhone and on Android.

## Not proven, and how to know

| Hypothesis | Test |
|---|---|
| The robot takes the phone and the PC at the same time | Request 4: read with both, twenty times |
| The PC hears the announcements with the rule that the installer already makes | Request 4: change the address of the robot and read |
| The window of the PC appears over a full-screen program | Request 5, on a real PC |

## Refused on purpose

The key on the phones of the family; the key readable by the API; giving it to every PC by itself; a second try, another PC or the phone
after a sending; commands by the direct channel; a kept state, a history or a reading in the background; schedules, rooms and map; a robot
of another version or product; the access of the project of the maker outside the app.
