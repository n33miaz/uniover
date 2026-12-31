# Air conditioners from the app

Goal: a person controls their own air conditioners from the app, with nothing bought, nothing installed at home and every
computer off. Sources were opened on 2026-12-27. **Read** means taken from the source linked; **not proven** means that no
real unit or real account was used. The decision is in
[ADR 0057](../../adr/0057-ar-condicionado-pela-nuvem-oficial.md). What each unit can do is in
[the study of the functions](air-conditioner-features.md), and the ways without the cloud of the maker are in
[the study of the direct connection](air-conditioner-direct.md).

## The ways that cost nothing

| Way | Needs | Tells the real state | Support | Verdict |
|---|---|---|---|---|
| Official cloud, [ThinQ Connect](https://github.com/thinq-connect/pythinqconnect) | A unit in the ThinQ app and a personal token | Yes; older units [every 5 minutes](https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/lg_thinq.markdown) | The maker's own SDK, Apache-2.0 | **Chosen** |
| Community integration, [ha-smartthinq-sensors](https://github.com/ollo69/ha-smartthinq-sensors) | The account of the ThinQ app | Yes | Unofficial service. Its own page says that the maker started blocking it and that who asks more often than every 300 seconds is blocked for 24 hours | Refused |
| Infrared from the phone, [`ConsumerIrManager`](https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/master/core/java/android/hardware/ConsumerIrManager.java) | An Android phone with an emitter, in the same room | No: it only sends | Part of Android; few phones have the emitter | Kept for units without a cloud |

The official cloud is the only one that works away from home with every computer off and is offered by the maker for this use.

## How it works

- The API makes the same few HTTPS calls as the SDK: list, profile, state and control. The address is fixed in the code by region.
- What the screen may offer comes from the profile of each unit. When a unit has a temperature only for some modes, `min`, `max`
  and `step` are null in the others.
- Each unit is described by one list, `controls`, with the rules of
  [section 7 of the study](air-conditioner-features.md#7-the-contract-that-is-missing). The closed list of ids, places and words is
  in `Domain/ClimateCatalog.cs`. `state` and `can` come from the same values, for the screen that reads only them.
- A command takes the fixed fields, or `set` from the id of a control to its value. An id that the unit does not have, a value out of
  the limits or a blocked control answers 422, and one function in both forms answers 400, before any call to the maker.
- With the unit off, every control is blocked except the power and the timer that turns it on. The same request may turn it on.
- Nothing runs in the background. The first read of a home with N units makes 1 + 2N calls and the next ones 1 + N; reads within
  5 seconds, or at the same time, share one. A command with one change makes 2 calls when the last read is that recent.
- After "too many calls" the module waits 60 seconds and answers `busy` with the last known state. A maker that does not answer
  shows as `busy` too, because the contract has no other word for it. Code 1309 on the list of units is `refused`: the token has no
  permission to list them.

## Turning it on

The module is **off**, and every route answers 404. It takes these settings, the last two as secrets of the host:

| Setting | Value |
|---|---|
| `Modules__Climate__Enabled` | `true` |
| `Modules__Climate__ApiKey` | The value of the `x-api-key` header |
| `Modules__Climate__TokenKey` | 32 random bytes in base64. Changing it makes every person connect again |

`Modules__Climate__Provider=Simulated` gives six units in memory, to build the screen: among them one that only
cools and has no swing, one that also heats, and one with four ways. Production refuses to start with it.

## Open points

- **The token is for personal and non-commercial use.** The [public page of the ThinQ API](https://smartsolution.developer.lge.com/en/apiManage/thinq_connect),
  section "PAT (Personal Access Token)", read on 2026-12-31, asks for the written consent of LG Electronics for additional
  services that it does not sanction. Without that consent the module stays off by default, and `module:climate` goes only to people of the
  owner's home, each with their own token.
- **Storing the token on a server.** No rule about it was found. The terms were searched only by keyword, so this is not a
  permission.
- **The limit of calls is not published** in the sources above. The 5 and 60 seconds are choices, both in the configuration.

## Not proven with a real unit

- **The state right after a command.** The API reads the unit again at once. An older unit may still tell the previous state.
- **Several changes in one request.** They go one by one, power first. After turning a unit on, the module waits
  2 seconds before the next change, as the official Home Assistant integration does. The answer takes that much longer.
- **Clearing the off timer.** When the profile accepts `UNSET` it is used; otherwise the hours and minutes go as zero.
- **The automatic wind.** `NATURE` is taken as the automatic one. When the detailed list has neither `NATURE` nor `AUTO`, it goes
  by `windStrength` and is read from there.
- **What is left out of the controls.** `ENERGY_SAVING` as a mode, because nothing says which mode comes after it; `usedTime` of the
  filter, which may be the time left; air purifying, which the maker does not tell back.
- **Error codes.** 2207 and 2301 to 2305 mean "not accepted now". The SDK names 2208 to 2214 as failure, delay and
  synchronization, so they are answered as a failure of the maker.

## Next steps

1. Connect one real account in a test environment, and go through the list above with one unit.
2. The screen, on the simulated units first.
3. Move `module:climate` to the shared list of permissions and give it a name in the People screen.
4. Erase the token when an account is revoked. Today it stays encrypted until the person disconnects.
