# What keeps working while UniOver updates

Four parts update on their own: the web, the server, the program of the PC (the agent) and the Android app. This page says what
a person loses while each one does, for how long, what proves it and what is missing. It turns on no
switch. It does not promise 100%: today nothing typed or trained was seen to be lost, but the PC stops for some seconds at each
version of the agent, and the defects below that are not marked as closed are open.

Read and measured on 01/01/2027, version 0.92.0, commit `1ca4d56d4`. How the agent installs and updates itself is in
[its own study](install-update.md) and is not repeated here.

**How to read it.** "Exercised" names a test that runs the case. "Read, not exercised" means that only the code was read. A time
without a source beside it is not a measure. Tests without a folder are in `apps/web/e2e/updates/`.

## In short

- **Web:** a new version waits for the person, also while a finger holds a key or the touchpad of the TV remote, up to 60 s for each press.
- **Server:** the page reconnects alone in about 0.3 s when the next server already answers. A command in that instant arrives, or fails
  with a notice. A command is done once (defect 5, closed), with an agent that declares `command.once.v1`.
- **Agent:** it is the one that stops. TV and PC control wait 5 to 15 s by the README, and the PC screen comes back with the program
  (for a guest, up to about 5 s later).
- **Android app:** the remote closes while Android replaces it. Read, not exercised.

## The table

| Module | Web | Server | Agent, swap off | Android app |
|---|---|---|---|---|
| **TV through the PC**: keys, text, apps | Keeps working [W1] | Stream back in about 0.3 s; commands [S1] | Stops for the restart and comes back; a key pressed meanwhile fails with a notice that leaves when the PC is back [A1] | Closes with the app [D1] |
| **TV straight from the phone** | Same page, same rule [W1] | Keeps working; exercised with no network, not with a server that answers 502 [S2] | Keeps working; does not use the PC. Read, not exercised | Closes with the app; the pairing stays [D1] |
| **PC control**: mouse, keys, text | Keeps working: the page on show is never reloaded [W2] | Keeps working on the direct channel for 40 s without a server [S3]; by the cloud, as the TV [S1] | Stops for the restart; a touch waits up to 5 s for it and then says "O PC está reconectando." [A2] | Closes with the app [D1] |
| **PC screen** | Keeps working [W3] | Keeps working for 40 s without a server [S3] | Lost at once; the picture comes back alone, with the program; for a guest, up to about 5 s after it [A3] | Closes with the app [D1] |
| **PC files** | A file on the way holds the version. Read, not exercised [W4] | The bytes do not pass through the server; starting one does. Read, not exercised | Stops and goes on from the last block alone [A4] | The piece in progress is lost and its rest is removed. Read, not exercised [D2] |
| **Air conditioner** | Keeps working [W5] | Stops while nobody answers, and nothing is sent later. Read, not exercised | Keeps working [A5] | Closes with the app [D1] |
| **Vacuum** | Keeps working [W5] | Keeps working: the phone talks to it. Read, not exercised | Keeps working [A5] | Closes with the app [D1] |
| **Training** | An open workout holds the version. Read, not exercised [W4] | Keeps working: what is saved waits in the queue and arrives once [S4] | Keeps working [A5] | What was saved stays; the rest notice is set again. Read, not exercised [D3] |
| **Home** | Keeps working [W6] | Keeps the last state. Read, not exercised | Keeps working [A5] | Closes with the app [D1] |
| **Settings** | A field being edited holds the version [W7] | Stops while nobody answers; a change fails with a notice. Read, not exercised | Keeps working [A5]; the sections about the PC wait for it | Closes with the app [D1] |
| **Sign-in** | A password being typed holds the version, as any edited field. Read, not exercised [W5] | An open session survives [S3]; a new sign-in waits. Read, not exercised | Keeps working; does not use the PC. Read, not exercised | The session stays: same app and certificate. Read, not exercised [D3] |

### Evidence

- **W1** `new-version-in-use.spec.ts`: the sheet of the TV stays; a held key is not cut.
- **W2** `new-version-in-use.spec.ts`: 47 characters typed while the version arrives, each delivered once and in order; a held key; a sheet.
  The page counts as in use as long as it is on show (`DirectChannel.pcInUse`), so it takes the version only after the person leaves it.
- **W3** `apps/web/e2e/update/silent-update.spec.ts`, "waits in every window while one controls the PC".
- **W4** Registered as work in progress: `pc-files.ts`, `open-session-work.ts` (`registerUnsavedWork`).
- **W5** The general rule, `update-decision.ts` and `live-screen-work.ts`: an open dialog, an edited field, a request on its way or a
  touch in the last 10 s holds the version. No test uses these screens.
- **W6** `apps/web/e2e/pwa/auto-update.spec.ts`.
- **W7** `new-version-in-use.spec.ts`: the name in the profile.
- **S1** `server-replaced.spec.ts`. Stream back in about 0.3 s with the next server ready, and in about 3.4 s when nobody answers for 2.5 s.
- **S2** `apps/web/e2e/tv-offline-native/tv-offline-native.spec.ts`.
- **S3** `apps/web/e2e/pc/server-restart.spec.ts`, 5 s and 40 s. The server side is in `ServerRestartTests.cs`,
  `DeliveryAcrossDropAndShutdownTests.cs` and `GracefulStopTests.cs`.
- **S4** `apps/web/e2e/offline-queue/offline-queue.spec.ts`, including an answer that is lost.
- **A1 to A5** `agent-restart.spec.ts`, with 12 s without the program. A3 and A4 measured about 2.9 s after the program.
  Told by the live connection that the PC is back, the page asks for the screen in about 20 ms, after 12 and 26 s without the program.
  A guest does not have that connection. Without it, the page asks again 5 s and 14.8 s after the fall and the server holds each try for
  up to 5 s, so the picture returned at once after 6, 9 and 16 s without the program.
- **D1** Android ends the process of an app that it replaces. What the app does when it is closed: `UniOverTv.handleOnDestroy`.
- **D2** `apps/mobile/README.md`, "Saving files".
- **D3** `apps/mobile/README.md`, "Updating the app"; `TimersTest.anUpdateOfTheAppSetsTheTimersAgain` covers the timers.

### Times

| What | Value | How |
|---|---|---|
| Live connection back, next server ready | 264 to 312 ms in 3 runs | `npx playwright test e2e/updates --project s23-fe`, Chromium, note of the test |
| Live connection back, 2.5 s with no server | 3.3 to 3.5 s in 3 runs | same |
| PC screen back after the program | 72 to 77 ms; 2.7 to 2.8 s for a guest | same; 12 and 26 s without the program (guest: 12 s), simulated PC |
| File whole after the program is back | 2.9 s | same; 3 MB, simulated PC |
| Program killed until the next one connects | 0.56 to 0.66 s in 3 runs | `uv run pytest tests/test_update_continuity.py --no-cov -s`, Linux, no supervisor |
| Swap seen until the new program and icon are up, Windows | 6.2 s and 4.1 s | job `agent-update-drill` of run 53151951481, phases B and C; time between two lines of the log, so it is not the gap of the connection |
| Longest gap with the swap on | 0.0 s | same job, phase C2 |
| Restart as a person sees it | 5 to 15 s | `apps/agent/README.md`; not measured here |

The gap of a restart on a real PC is already written by the supervisor: `update.window` with `mode=restart`, in the diagnostics.
Reading ten of them gives the number this table does not have.

## Mixed versions

Parts of different versions live together for minutes (server and web), days (agent) or months (Android app). Each test below uses
an old side made up by the test. None runs a real older build.

### Old web, new server

- **Proved:** code files that are gone (`stale-shell.spec.ts`), a version that arrives broken (`silent-update.spec.ts`), the files of the
  last versions kept in the image (`retained-assets.test.mjs`, `retain-live-assets.test.mjs`), unknown values of the TV (`tv-types.spec.ts`).
- **Missing:** a check that the new `contracts/http/openapi.json` still serves the previous one. `contracts-sync` only compares the
  file with the code of the same commit. Also missing: an unknown 409 in the TV and in the PC.
- **Fails without a clear notice:**
  - Any TV route with a 409 of a new kind says "Este app não está mais instalado na TV." (`tv-errors.ts`).
  - Any PC route with a 409 of a new kind says "Nenhum PC com o controle ligado." (`pc-failure.ts`).
  - `GET /tv/power/schedule` with a new result may say that the schedule was cancelled (`power-sheet.ts`, `lastResult`).

### Old agent, new server

- **Proved:** the server asks the agent only for what it declared in `hello`. `PcControlKeyTests`, `PcControlTextTests`,
  `PcControlClickTests`, `PcFilesTests`, `PcRtcTests`, `PcLidTests`, `PowerOnTests`, `PresenceTests`, `TvInputsTests`, `PairTests` and
  `TvLivreTests` have the case of an older agent. An agent without the quick return keeps the old close (`ServerRestartTests`).
- **Missing:** a real older agent against the API of the commit.
- **Fails without a clear notice:**
  - `POST /tv/power/on` answers 202 without a result when the agent cannot turn the TV on, and the web says nothing (`tv-store.ts`, `turnOn`).
  - `pc.pointer.v1` has no answer, so a refusal never reaches the person.
  - A type sent without asking for its capability is refused as `invalid_message`, and the web shows its general text.
  - `POST /tv/presence` is also silent, on purpose.

### Old app, new server

The app loads the site, so the real pair is an old bridge with a new web.

- **Proved:** `native-shell-update.spec.ts`, `outdated-install.spec.ts`, `native-plugins.spec.ts`, `phone-tvs.spec.ts` and
  `pc-files-deliver.spec.ts`, all with a made-up bridge.
- **Missing:** an older APK opening the current site.
- **Fails without a clear notice:**
  - Without `UniOverVacuum`, the address of the vacuum goes to the home and does not say why (`vacuum.guard.ts`).
  - When `UniOverTv.info` fails, the page acts as if the app had no remote (`phone-tvs.ts`).

### New web, old agent

- **Proved:** functions the PC did not declare are not offered: `pc-key-v2.spec.ts`, `pc-store.spec.ts`, `pc-failure.spec.ts`,
  `shortcut-grid.spec.ts`, `screen.page.touch.spec.ts`, `tv-inputs.spec.ts`, `pair-sheet.spec.ts`. A refusal says "Este computador precisa
  de uma atualização para fazer isso."
- **Missing:** the texts of the refusals below.
- **Fails without a clear notice:**
  - `adb-rebind-unsupported` and `inputs-unsupported` are unknown to the web: a general failure, and the text about an app that is gone.
  - `tv-livre-unsupported` blames the TV when the cause may be the agent (`livre-errors.ts`).
  - Zoom, now playing and the slide number only disappear; nothing says that an update brings them.
  - `agent_starting`, only with the swap on: "A TV não fez isso." and "O PC não executou o comando."

## The criterion of `update_handover`

The criterion is in `apps/agent/README.md`: five swaps in a row on a real PC, at most 3 s from the confirmation to the new program
being the owner, no `update.handover_forced` or `update.handover_failed`, and no key stuck.

| Item | State |
|---|---|
| The swap works from end to end | Met in the drill, on a Windows runner: run 53151951481, phase C2 |
| No moment without an agent | Met in the drill: longest gap 0.0 s |
| Commands answered during the swap | Met in the drill: every test key was answered, and none was refused for more than 4 s |
| At most 3 s to be the owner | Not proven. The drill only warns above 5 s and its log does not print the value |
| Five in a row | Missing. The drill does one per run |
| On a real PC | Missing |
| No forced and no failed swap | Missing on a real PC |
| No key stuck | Covered by tests with a made-up keyboard (`test_handover_run_release.py`); missing on a real PC |

**Smallest plan**

1. Print `connected_to_ready_s` in the line of phase C2 and refuse above 3 s. One file, `upgrade_drill.py`, and its test.
2. Give `agent_starting` its own text in the web (correction 9): with the swap on, a person can see it.
3. On one real PC, set `update_handover = true` in `agent.toml` and let five versions enter. Hold Alt by the phone in one of them.
4. Read the five `update.window` lines and look for the two diagnostics. All five pass: propose the new default, in its own pull
   request. One fails: the count starts again after the correction.
5. Going back is the same key with `false`. For every PC at once, `Agent__Handover__Enabled=false` and a restart of the API.

The limitations the README lists are not all part of the criterion. The one to look at before step 3 is the old program being
ended before it releases the keys: its 10 s may be shorter than the sum of its closing steps.

## Corrections

In the order a person notices. Each one is independent and ready to be asked for. "Fails first" is the test to see failing; the
ones marked **kept** are already in the repository as known failures, and removing the mark is part of the correction. The ones marked (closed) are done, with the test that proves each one.

| # | What the person notices | Cause | Files | Fails first | Size |
|---|---|---|---|---|---|
| 1 (daily limit closed) | The PC stopped for seconds at each version, many times a week; now at most once a day by itself | The agent restarts for every version. Left: the restart of that one swap, which ends with the criterion above | `adapters/self_update.py`, `adapters/update_history.py`, `config.py` | Passes: `test_self_update_daily_limit.py` | Done; the criterion is open |
| 2 (closed) | On the TV, "O PC está reconectando." stays over the remote after the PC is back | Nothing closes the sheet when its cause ends | `tv-pc-back.ts`, `tv-store-failures.ts`, `failure-help.service.ts` | Passes: `agent-restart.spec.ts`, "the notice of the restart leaves by itself" | Small |
| 3 (closed) | During a deploy, the TV says "Sem Internet" and "Confira a internet do celular." | A 502 of the proxy counts as no answer (`isUnanswered`), and no answer opens the sheet of the network | `api-problem.ts`, `tv-errors.ts`, `failure-help.ts` | Passes: `server-replaced.spec.ts`, "whose answer the proxy lost", and `tv-errors.spec.ts` | Small |
| 4 (closed) | Holding volume for more than about 10 s, the page reloads under the finger | Between two sends nothing says that the finger is down; the last use is the first touch | `finger-down.ts`, used by `key-button.ts` and `touchpad-surface.ts` | Passes: `new-version-in-use.spec.ts`, "a key held on the TV" | Small |
| 5 (closed) | One touch counted twice, or the click repeated, at the instant of a deploy | Chromium sends a request again when a connection it was reusing ends without an answer. Each touch now has an `X-Operation-Id`, the same in both, and the agent, the only point two servers share, does it once and answers both | `agent-carrier.ts`, `pc-api.ts`, `AgentGateway.cs`, `core/command_once.py` | `server-replaced.spec.ts`, "it is not done twice", two tests; `test_command_once.py`; `OneTouchDeliveryTests.cs` | Done |
| 6 (closed) | When the PC returned between two tries, the PC screen stayed away for some seconds more | The direct channel waited 5, 15 and 60 s between tries and did not hear that the PC returned. At 22 s the 20 s timer of the screen already had a try on its way; the late returns were near 12 and 26 s | `pc-arrival.ts`, `direct-backoff.ts`, `direct-channel.ts` | Passes: `agent-restart.spec.ts`, "told that the PC is back", two tests; `direct-channel-arrival.spec.ts` | Small |
| 7 | After an update, Alt or a mouse button may stay pressed on the PC | The supervisor ends the program by force, and only the swap without downtime releases what it held. Rare: the swap waits for 60 s without use, 10 minutes at most | `composition/connection_startup.py`, `connection.py` | **Kept:** `test_update_continuity.py::test_the_next_program_lets_go_of_what_the_killed_one_held` | Small |
| 8 | A wrong reason after a new kind of refusal | An unknown 409 falls in the text of another one | `tv-errors.ts`, `pc-failure.ts`, `power-sheet.ts` | New: an unknown kind gives a general text, in the specs of the three files | Small |
| 9 | "A TV não fez isso" while the new program takes over | `agent_starting` has no text. Only with the swap on | `tv-errors.ts`, `pc-failure.ts` | New: the code says that the PC is starting | Small |
| 10 | Turning the TV on does nothing and says nothing, with an old agent | The 202 without a result is ignored | `tv-store.ts` | New: an empty answer says that the PC needs an update | Small |
| 11 | "Falhou" without the reason, for an old agent | `adb-rebind-unsupported`, `inputs-unsupported` and `tv-livre-unsupported` are unknown or blame the TV | `tv-adb-permission-failures.ts`, `tv-errors.ts`, `livre-errors.ts` | New: each kind says that the PC needs an update | Small |
| 12 (closed) | A command right after a deploy waited for the PC to change servers | Nothing started the swap of servers. The server that leaves now tells the PC on its shutdown and closes the old connection only after the PC is on the new one, or after 3 s (`SwapWaitSeconds`) | `AgentHub.Shutdown.cs`, `AgentConnections.Grace.cs`, `GetModuleInfo.cs` | Passes: `ServerSwapTests.cs`, "AShutdown_TellsTheAgentThatDeclaresTheSwap" | Done |
| 13 | Nothing today; it avoids the next one | No check compares the contract with the previous release | `contracts/scripts` | New: removing a field of an answer fails | Small |
| 14 | Unknown: the remote while the Android app updates | Never exercised | `androidTest`, in the emulator job | New: install the same app over itself with the remote open; the page and the TV come back | Medium |

## What is not proven here

- **Safari on a phone.** The times above are of Chromium. The same tests pass on WebKit for Linux, which did not send a command twice;
  a real iPhone was not tried.
- **One touch, one time.** The agent remembers 512 touches for 2 minutes, in memory. A program that restarts between the two requests
  has forgotten the first one. An older agent, or an older web, works as before the correction. Turning the TV on and choosing an input
  send no id yet: the agent takes one, and repeating either leaves the TV in the same state.
- **The public address.** The double send was seen on HTTP/1.1, against a server of the test. A separate trial on HTTP/2 gave the same
  result when the connection ended, with or without a warning before. What the proxy of the host does in a deploy was not measured.
- **The server itself.** No test here runs the real API. Its answers during a restart were copied from `AgentGateway.cs`,
  `TvCommandRunner.cs` and the defaults of `DevicesTransportOptions.cs`.
- **Migrations.** The old code runs on the new schema for some minutes. The policy is at the top of `deploy.yml`; no test runs the
  previous release against the new schema.
