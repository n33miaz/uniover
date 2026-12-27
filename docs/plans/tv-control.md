# TV control: finding, pairing and using a TV

What to improve in the search, the pairing and the use of a TV, in the order it should be built. Read on 2026-12-27
at `develop` `c1f64f1`. Each row of the table can be built alone. Decisions already taken stay in the ADRs
([0047](../../adr/0047-tv-pelo-proprio-celular.md), [0049](../../adr/0049-entradas-da-samsung-por-nome.md)).

**Measured** means that a number came from running code of this repository, without a real TV. **Hypothesis** means that
nobody measured it, and the test that would prove it follows.

## Today

1. The phone app (`apps/mobile/.../tv`) and the agent on a PC (`apps/agent`) each control Android TV, Samsung and Roku.
2. **Phone search:** one port per family on the /24 around the phone (`core/PortSweep.java`); Android TV also by mDNS
   (`core/NsdBrowser.java`). The list goes to the page once, at the end (`core/TvSessions.java`, class `Search`).
3. **PC search:** the same three ports and the same mDNS (`adapters/tv_discovery.py`). SSDP exists only to find again a
   TV that is already known (`adapters/tv_locate.py`, `core/tv/locator.py`).
4. **Pairing:** a six-character code (Android TV), "Allow" (Samsung) or nothing (Roku). A full code sends itself.
5. **Session:** the page opens it; a return to the app reopens it before the page asks (`TvSessions.setVisible`).
6. **Typing:** the phone's field is mirrored on the TV (`panels/keyboard-panel.ts`, `androidtv/TextEntry.java`).
7. **Apps and inputs:** from the TV; on Android TV they need ADB. Without it an app opens by a `market://launch` link.
8. **Cleaning:** by ADB (`adb/Cleanup.java`, `core/tv/cleanup.py`). Apps are closed only when the owner allowed it.

### Measured

| What | Result |
|---|---|
| `PortSweep` of the phone, /24 where all but one address are silent, 3 runs for each case | It ends at 8.0 s, the limit of a search, with one family or three |
| The same sweep, TV at `.20` / at `.254` | It answers after 8 to 49 ms / after 3.5 s, and the person sees either one at 8 s |
| The same sweep, /22 network, TV outside the /24 of the phone | Never asked, so never found |
| `scan_hosts` of the agent, same /24, 1 s for each silent address, 3 runs | It ends at 2.0 s |

The phone numbers use `FakeLan` from the tests, with the default `TvLimits`. The agent ones use a fake `connect`.

## What the sources say

Every source below was opened on 2026-12-27. The number in brackets is used in the table.

- **[1] Android, local network permission** (Android 17, API 37). An app that targets 37 needs `ACCESS_LOCAL_NETWORK`
  for TCP, UDP, mDNS and SSDP. A system picker (`FLAG_SHOW_PICKER`) lets the person choose one device without that
  permission. Without the permission, a TCP connection usually ends in a timeout.
- **[2] Android, `NsdManager`.** `resolveService` is deprecated since API 34. `registerServiceInfoCallback` with a
  `DiscoveryRequest` finds and resolves in one step, on every Android 14 and newer.
- **[3] Android, `ComponentCallbacks2`.** The system does not send `TRIM_MEMORY_RUNNING_CRITICAL` to apps on API 34 to
  37. For an app in the background the levels are `UI_HIDDEN` and `BACKGROUND`; `COMPLETE` is deprecated since API 35.
- **[4] Android source, 14.0.0_r1 and 15.0.0_r1**, `setProcessMemoryTrimLevel`, which serves `am send-trim-memory`. It
  refuses a level that is not above the one the process already has, and a background level for a process in front. In
  14.0.0_r1, [`AppProfiler`][4p] gives background processes `BACKGROUND` (40) or more when memory is low.
  `RUNNING_CRITICAL` is 15.
- **[5] Android, memory on TV.** TVs with 1 GB, and 4K ones with 1.5 GB, count as low-memory devices. Under pressure the
  volume panel and the way to the home screen get slow.
- **[6] Home Assistant, Android TV Remote.** A change in the Play Store stops opening by application id "for many
  apps". A deep link is the most reliable way. It lists links for YouTube, Prime Video, Disney+ and others.
- **[7] Home Assistant, manifests** of [Samsung][7s], [Roku][7r] and [LG][7l]. Samsung is found by SSDP and by
  `_airplay._tcp`; Roku by SSDP (`roku:ecp`); LG by SSDP (`urn:lge-com:service:webos-second-screen:1`).
- **[8] Home Assistant, Samsung.** The TV refuses the remote channel from another subnet.
- **[9] `androidtvremote2` 0.3.3** (November 2026, Apache-2.0). Its key list has `ENTER`. It can also send voice, as
  audio, to the assistant of the TV. It checks a pairing code before it sends anything, as our app does.
- **[10] `samsungtvws`**, `remote.py`. `SendInputEnd` exists beside the `SendInputString` we use.
- **[11] `rokuecp`**, `const.py`. `Enter` is a valid key of a Roku.
- **[12] `aiowebostv` 2.1.0** (December 2026, Apache-2.0) and the [LG page of Home Assistant][12h]. webOS 2.0 and newer
  is controlled by a WebSocket on port 3001 (TLS). The person accepts a question on the TV, which then gives a key.
- **[13] Home Assistant, Android Debug Bridge.** Some newer devices only offer "Wireless debugging", on a port that is
  not 5555 and that can change. [Android][13a] offers it on TVs from Android 13 on, with a pairing code.
- **[14] OpenWrt, options of an access point.** `ap_isolate` keeps the wireless clients apart from each other.
- **[15] Android, `SpeechRecognizer`.** It is likely to send audio to a server. The variant that stays on the device is
  marked for deprecation in the next version.

The documentation site of Roku could not be opened from where this was written, so nothing here depends on it.

[1]: https://developer.android.com/privacy-and-security/local-network-permission
[2]: https://developer.android.com/reference/android/net/nsd/NsdManager
[3]: https://developer.android.com/reference/android/content/ComponentCallbacks2
[4]: https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/android-14.0.0_r1/services/core/java/com/android/server/am/ActivityManagerService.java
[4p]: https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/android-14.0.0_r1/services/core/java/com/android/server/am/AppProfiler.java
[5]: https://developer.android.com/training/tv/playback/memory
[6]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/androidtv_remote.markdown
[7s]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/samsungtv/manifest.json
[7r]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/roku/manifest.json
[7l]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/webostv/manifest.json
[8]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/samsungtv.markdown
[9]: https://raw.githubusercontent.com/tronikos/androidtvremote2/main/README.md
[10]: https://raw.githubusercontent.com/xchwarze/samsung-tv-ws-api/master/samsungtvws/remote.py
[11]: https://raw.githubusercontent.com/ctalkington/python-rokuecp/main/src/rokuecp/const.py
[12]: https://raw.githubusercontent.com/home-assistant-libs/aiowebostv/main/aiowebostv/webos_client.py
[12h]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/webostv.markdown
[13]: https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/androidtv.markdown
[13a]: https://developer.android.com/tools/adb
[14]: https://raw.githubusercontent.com/openwrt/openwrt/main/package/network/config/wifi-scripts/files-ucode/usr/share/schema/wireless.wifi-iface.json
[15]: https://developer.android.com/reference/android/speech/SpeechRecognizer

## Improvements, by benefit for the person divided by size

Paths are short: `tv/` is the TV package of each app. S, M and L are small, medium and large.

| # | Improvement | Benefit for the person | Evidence | Files | Size | Risk | Undo | Proof |
|---|---|---|---|---|---|---|---|---|
| 1 | Open well-known apps by their own link when there is no ADB | A shortcut opens the app instead of failing | [6]; `native-carrier.ts` only uses `market://launch` | web `tv/data/transport/native-carrier.ts` | S | A link may open another screen of the app | Empty the table of links | Unit test; on a TV without ADB, each app opens |
| 2 | Keep the pairing open after a mistyped code | Fix one letter instead of starting over with a new code | `CodePairing.finish` notices it before sending; `PairingAttempt.finish` closes anyway | app `tv/androidtv/CodePairing.java`, `tv/core/PairingAttempt.java`, `TvSessions.java`; web `tv-add-flow.ts` | S | A pairing that stays open too long | A limit of 1 try | JVM test: wrong code, then the right one, on the same connection |
| 3 | Show each TV as soon as it is found | Under 4 s for most TVs, instead of 8 s for all | Measured above | app `tv/core/TvSessions.java`, `UniOverTv.java`; web `phone-pairing.ts`, `tv-add-flow.ts` | M | The list moves under the finger | The page ignores the event | JVM test with `FakeLan`; time to the first TV |
| 4 | Ask for memory with a level Android accepts | "Clean" has an effect when the TV is short of memory | [3], [4], [5]; both sides send `RUNNING_CRITICAL` | app `tv/adb/Cleanup.java`; agent `adapters/tv_adb_cleanup_actions.py` | S | An app reloads its images when it comes back | The level is one constant | Hypothesis, test below |
| 5 | Find Samsung and Roku by SSDP, and Samsung by mDNS, beside the sweep | A TV outside the /24 appears | [2], [7]; measured above | app `tv/samsung/`, `tv/roku/`, `tv/core/NsdBrowser.java`; agent `adapters/tv_discovery.py` | M | More answers to check | A switch for each source | Test with a fake /22 |
| 6 | Say when the network may keep devices apart | The person changes the Wi-Fi instead of trying again | [14]; the empty screen only says "turn it on" and "same Wi-Fi" | app `tv/core/PortSweep.java`; web `tv-add-flow.html` | S | A false hint when the TV is just off | Remove the tip | Test: every address silent shows the tip, one refusal does not |
| 7 | A "done" key that confirms the typed text | Search without leaving the keyboard | [9], [10], [11]; `keyboard-panel.ts` says the TV has no Enter | `contracts/agent/messages/`, API, agent, app, web | M | An app that ignores it | Do not declare the capability | Hypothesis, test below |
| 8 | Open the session of the last TV while the page still loads | The first key works sooner after a cold start | `setVisible` already does it on a return, not on a new process | app `MainActivity.java`, `tv/core/TvSessions.java` | M | A session nobody uses | A limit in `TvLimits` | Hypothesis, test below |
| 9 | Turn on the Samsung inputs, by name | Change to the game console in one tap | ADR 0049; the code is ready and off (`SamsungOptions.inputs`) | app `tv/samsung/SamsungOptions.java` | S | The channel has no documentation | The same switch | List and change on a real TV first |
| 10 | Offer the system picker when the local network permission is refused | An Android TV can still be added | [1], [2]; today the search ends there | app `tv/core/NsdBrowser.java`, `UniOverTv.java` | M | Android 17 only, one TV at a time, no Samsung or Roku | Hide the button | Device with Android 17: refuse, pick, pair, press a key |
| 11 | LG (webOS) as a fourth family | A TV brand that has no control here at all | [7], [12] | app `tv/lg/` (new), agent `adapters/`, contracts, web | L | Behavior changes between versions | The family is not offered | Fake TV in the tests, then a real one |
| 12 | Allow ADB by "Wireless debugging" | Apps, inputs and cleaning on TVs without port 5555 | [13]; `AdbWire.java` only knows the older greeting | app `tv/adb/` | L | A pairing protocol to write and review | Keep only the present way | Android 13 TV image: pair, list the apps |

Notes on the rows:

- **3.** The end of the search does not change. "Under 4 s" is the 3.5 s measured plus the check of who the
  TV is; one that only answers the second question of the sweep still takes up to 8 s.
- **4.** Test: on a TV with an app in the background and little free memory, run
  `adb shell am send-trim-memory <package> RUNNING_CRITICAL; echo $?` and then the same with `COMPLETE`. Read
  `MemAvailable` before and 5 s after each one. An error in the first and none in the second proves it. An app in front
  accepts no background level, so `RUNNING_CRITICAL` stays for that one. Nothing is closed in either case.
- **5.** The address rule does not change: only the private network of the phone, never the gateway. A TV of another
  subnet stays out, and a Samsung would refuse it anyway [8]. With [2], several TVs are resolved at the same time,
  instead of one by one with up to 2 s each.
- **7.** Test: with the search of YouTube open, `adb shell input keyevent 66` on an Android TV, and the equivalent on
  the other two. It counts if the search runs.
- **8.** Test: `node apps/mobile/tools/app-speed.mjs --only cold` before and after, plus the time from the start of the
  process to the first key accepted by the fake TV. Only when the app was opened on the remote, and only the TV this
  phone used last. It does not turn the TV on.
- **11.** The library does not check the certificate of the TV. The family here has to keep the certificate seen at the
  pairing and accept only that one, as Samsung does, and never fall back to the port without TLS.
- One point for the owner.

### Already done, so not proposed

- The full code sends itself, and a mistyped one is noticed on the phone.
- A TV that changed its address is found again, and proves who it is before it gets any command.
- Wake-on-LAN goes to the broadcast address of the network and to the limited one.
- Dictation: the microphone of the phone's keyboard fills the same field, because the field follows its final value.
  Hypothesis: dictate a phrase with an Android keyboard and with an iPhone one, and compare it with the TV.
- A shortcut on the app icon opens the TV remote.
- Telling a TV that is off from one that is out of reach has an open pull request (#2722).

## Looked at and refused

| Idea | Why not |
|---|---|
| Send the voice to the assistant of the TV [9] | The recording would leave for the company behind that assistant |
| A microphone button of our own [15] | Asks for the microphone, may send audio to a server, and the keyboard already does it |
| Sweep the whole /22 or /16 | 4 to 256 times more connections for what one SSDP question answers |
| Let the person type the address of the TV | The bridge has no addresses by decision (ADR 0047), and row 5 covers the case |
| Start the pairing by itself when there is only one TV | The TV would show a code that nobody asked for |
| Reuse the pairing of the PC on the phone | Refused in ADR 0047: a key would cross the network |
| Close background apps by default | The owner decides that, per TV |
| Fire TV by ADB [13] | Needs developer options turned on, and ADB would be the only channel, not a helper of a paired TV |
| Samsung inputs by SmartThings | Paid (ADR 0049) |
| Reach a TV on another subnet | The TV refuses it [8], and the address rule would have to be loosened |

## The first three to build

### 1. Open well-known apps by their own link

> In `apps/web/src/app/modules/tv/data/transport/native-carrier.ts`, the command `launch` opens an app of an Android TV
> by `market://launch?id=<package>` when the TV did not allow ADB, or when ADB did not open it. Home Assistant reports
> that this link stopped working for many apps. Add a constant table from package to link and use it in both places; a
> package that is not in the table keeps the present link. Start with `com.google.android.youtube.tv` to
> `https://www.youtube.com`, `com.amazon.amazonvideo.livingroom` to `https://app.primevideo.com` and
> `com.disney.disneyplus` to `https://www.disneyplus.com`. Only `https`, `http`, `market` and `vnd.youtube` links pass
> the native check (`TvRules.LINK_SCHEMES`), and that list does not change. Samsung and Roku stay as they are. Test
> first, in `native-carrier.spec.ts`: a known package without ADB, a known one after ADB failed, an unknown one, and a
> Samsung. Then, on an Android TV without ADB, open each app from its shortcut, and try `https://www.netflix.com/title`
> for `com.netflix.ninja`: add it only if it opens the app. It needs no new version of the phone app.

### 2. Keep the pairing open after a mistyped code

> In the Android app, a wrong code of an Android TV ends the pairing, and the TV has to show another code. The first two
> characters are a check of the rest, so `CodePairing.finish` notices most mistakes before it sends anything; still,
> `TvSessions.pairFinish` forgets the attempt and `PairingAttempt.finish` closes the connection. Tell the two cases
> apart: a code refused on the phone keeps the same connection and the same code on the TV, up to 3 tries in all
> (a field of `TvLimits`) and within the present 2 minutes; a code refused by the TV ends the pairing, as today. No
> second secret is ever sent on one connection. The page asks for this with a new option of `pairFinish`, and an app
> that gets no option closes the connection as today, so an older page keeps working; the first case has its own code in
> `TvError`. `tv-add-flow.ts` then stays on the code screen, with the field empty and one line that says the code did
> not match. An older app answers `wrong_code`, and the page asks for a new code, as today. Tests first, in
> `PairingAttemptTest`, `CodePairingTest` and `tv-add-flow-phone.spec.ts`: wrong then right on one connection; three
> wrong ones end it; a refusal of the TV ends it; leaving the screen still takes the code off the TV. The pairing by the
> PC stays as it is.

### 3. Show each TV as soon as it is found

> In the Android app, `UniOverTv.discover` answers only when the whole search ends, which takes 8 s on a common network,
> even when the TV answered in the first second. Add an event `tvFound` with `id`, `family` and `name`, sent once a TV
> is identified and `Search.recognize` ended, so a TV this phone already paired comes with the `id` of `list`. The `id`
> is the one the final answer has, and a TV seen at two addresses is told once; a name that comes later repeats the
> event with the same `id`. The answer of `discover` does not change. `pairStart` with such an `id` works during the
> search and ends it. In the page, `phone-pairing.ts` hands each TV to `tv-add-flow.ts`, which shows the list from the
> first one on, adds the next ones at the end and never reorders them; "none found" still waits for the end. An app
> without the event works as today. Address rules, limits and permissions do not change. Tests first, in
> `TvSessionsTest` and `tv-add-flow-phone.spec.ts`: the first TV arrives before the end; ids match; a paired TV is not
> told as new; choosing one ends the search; a page that leaves gets no more events. Document the event in
> `apps/mobile/README.md`. Measure the time to the first TV with `FakeLan`, a silent /24 and the TV at `.254`: under
> 4 s, against 8 s now.
