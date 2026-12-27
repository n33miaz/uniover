# Apps shell: study and ranked improvements

What the shell of the web app and of the Android app does today, what the sources say, and at most twelve improvements that
can each be built alone. Nothing here changes a port, the sign-in, the pairing or the encryption. The security of the system
is out of scope. Read on `develop` at `c1f64f1`, 27 December 2026.

Words used below: **measured** means a number taken from this repository; **read** means seen in the code and not run;
**hypothesis** means not proven, and it comes with the test that would prove it.

## Today

1. **Opening.** `apps/web/src/index.html` paints a skeleton with the HTML; `core/preload/` loads the areas in idle time.
2. **Worker.** `apps/web/src/sw.ts` asks the network for the page, waits 1.5 s (`core/pwa/sw-navigation.ts`), then opens the
   saved one. It saves the whole app at install (`core/pwa/sw-precache.ts`).
3. **Update.** `core/pwa/update-decision.ts` lets a new version in only when nobody loses anything: no edited field, open
   dialog, running workout or recent touch. A page looks for a version every 60 s (`core/pwa/pwa-update-options.ts`).
4. **Without network.** The saved pages open, and writes wait in one queue per account (`core/offline-queue/`), which also asks
   the browser for persistent storage. On Android a paired TV still takes commands.
5. **Android.** `apps/mobile` opens the live site in a WebView (Capacitor 9.2.1). `MainActivity.java` adds the offline page,
   files, sharing, volume keys, passkeys and alarms.
6. **Notifications.** Only the Android app has them, set on the phone: the TV timer and the end of a rest. There is no push.
7. **Accessibility.** The end-to-end tests run axe and refuse a target under 44 px (`e2e/screens/screen-helpers.ts`).

### Measured

| What | Result | How |
|---|---|---|
| First load, compressed estimate | 145 kB (577 kB raw; the 500 kB warning is passed) | `npm run build` |
| Saved by the worker at install | 293 files, 4.65 MB raw, about 1.7 MB with text in gzip | same, and gzip of each file |
| Inicio, first visit, slow 4G, processor 4 times slower | 7.2 s | `e2e/module-open/open-measure.spec.ts`, 3 runs |
| Inicio, worker ready, processor 4 times slower | 1.84 s, 1.20 s of it until the session is confirmed | same |
| TV and Treino after a tap, worker ready | 0.40 s and 0.80 s | same |
| Android, cold start, pages saved | first frame 0.89 s, content 1.68 s, tap answered 2.07 s | `Android app speed`, run 51816734797, emulator, 10 runs, "after" |
| Android, return from the background | tap answered 0.77 s | same |
| Android package | 1,105,250 bytes, limit 12 MB | release asset, `check-apk.sh` |
| Width of 320, 844 and 1280 px, six areas | no sideways scroll | browser script |

The browser numbers come from Chromium on a server with a simulated API of 150 ms (the delay of slow 4G in its row), not from
a phone. The emulator numbers are not a phone either: only the difference between two builds is worth reading.

**What an update costs.** Three production builds, compared by file:

| Change in the source | Files with a new name | Downloaded (gzip) | Files whose own content changed | Their size (gzip) |
|---|---|---|---|---|
| None | 0 of 231 | 0 | 0 | 0 |
| One word in the routes of Compras | 202 of 231 | 1,298 kB | 1 | 1.7 kB |
| One number in `pwa-update-options.ts` | 202 of 231 | 1,298 kB | 17 | 383 kB |

"Own content" ignores the names of other files written inside. A file carries the hashed names of the ones it imports, so one
new name renames whoever imports it; 199 files mention the name of `main`. The last 50 commits of `develop` were all of the
same day, 33 of them touched `apps/web`, and the Deploy workflow ended well 72 times that day before 13:00 UTC. A phone
downloads only the versions it meets, so the real total is a hypothesis: count the bytes of `/chunk-*` in the server log.

## What the sources say

Each one was opened. The number is used in the table.

1. **Back in a WebView.** Without an enabled callback the system handles the gesture; at the root it goes to the home screen.
   A WebView is the example given for a callback of the app. [Custom back](https://developer.android.com/guide/navigation/navigation-custom-back),
   [predictive back](https://developer.android.com/guide/navigation/custom-back/predictive-back-gesture).
2. **Renderer gone.** The system may end the renderer to get memory back. If `onRenderProcessGone` does not return `true`, the app
   ends too, and newer Android versions make that more likely on the return to the app.
   [Handle termination](https://developer.android.com/develop/ui/views/layout/webapps/handle-termination).
3. **State.** After the process ends, the history is lost unless it is saved; the saved state of the whole process has 1 MB.
   [Manage state](https://developer.android.com/develop/ui/views/layout/webapps/manage-state).
4. **WebView start.** `startUpWebView` gives no benefit when the WebView is used right after it.
   [Optimize startup](https://developer.android.com/develop/ui/views/layout/webapps/optimize-webview-startup), webkit 1.18.0.
5. **Baseline Profiles.** About 30% faster code from the first launch, but outside Google Play the gain may wait for the
   background compilation, likely overnight. [Overview](https://developer.android.com/topic/performance/baselineprofiles/overview).
6. **Preconnect.** Best about one second before the connection is needed; a prefetch may be left to a service worker that
   controls the page. [Speculative loading](https://developer.android.com/develop/ui/views/layout/webapps/speculative-loading).
7. **Radio.** On the 3G radio used as the example, each transfer keeps it drawing energy for at least 18 s.
   [Network access](https://developer.android.com/develop/connectivity/network-ops/network-access-optimization).
8. **Browser support**, [`@mdn/browser-compat-data` 8.1.14](https://www.npmjs.com/package/@mdn/browser-compat-data), 17 December 2026:

   | Function | Chrome Android | WebView | iPhone |
   |---|---|---|---|
   | Import maps | 89 | 89 | 16.4 |
   | Push | 42 | no | 16.4, app on the home screen |
   | Vibration | 32 | 4.4.3 | no |
   | Background sync | 49 | no | no |
   | Screen wake lock | 84 | 84 | 18.4 |
   | Compression dictionaries | 130 | 130 | no |

9. **`@capacitor/app` 9.0.3** (package source): it is the plugin that connects the back gesture to the page. The core package
   9.2.1 has no back handling, and its `onRenderProcessGone` answers `false` when nobody listens.
10. **`@angular/router` 22.3.4** (package types): `TitleStrategy` sets the title of the page after each navigation.
11. **`axe-core` 4.14.1** (package rules): `document-title` only checks that the title is not empty, so one fixed title passes.

## Improvements

Ordered by benefit for the person divided by size. Benefit goes from 1 to 5 and is a judgement. "S" is the source above.

| # | Improvement | Benefit | Evidence | Files | Size | Risk | Undo | Proof |
|---|---|---|---|---|---|---|---|---|
| 1 | The back gesture of Android goes back inside the app | 5: today it leaves the app from any screen | Read: no callback in `MainActivity` nor in Capacitor; S1, S9 | `MainActivity.java`, `core/native/` | Small | A page that never lets the person leave | Remove the callback | JVM test, then a device test of three screens |
| 2 | An update downloads only what changed | 5: from 1,298 kB to as little as 1.7 kB each | Measured above; S8 | `scripts/`, `index.html`, `PwaExtensions.cs`, `SecurityHeaders.cs` | Medium | A page that does not start | Build switch, back to hashed imports | Compare two builds; the update tests |
| 3 | The app survives the end of the renderer and reopens where the person was | 4: today it closes, or comes back at Inicio | Read: `false` in Capacitor, no handler here; S2, S3 | `MainActivity.java` | Small | A page that crashes in a loop | Remove the override | JVM test; `chrome://crash` on the emulator |
| 4 | Each screen says its name | 4 for who uses a screen reader | Measured: the title is `UniOver` in six areas; outside Ajustes the focus falls on `body` | `core/layout/app-shell.ts`, a `TitleStrategy`, route data; S10, S11 | Small | Focus taken from a field that opens focused | Remove the strategy and the focus | End-to-end test of title and focus for each area |
| 5 | Look for a new version every 15 min, not 60 s | 3: battery and data on a screen left open | Read: 60 s in the code, 15 min in `apps/web/README.md`; S7 | `pwa-update-options.ts` | Small | A version arrives later on an open screen; opening and return still look at once | One number | Existing test of the interval |
| 6 | The session answer brings the account | 3: one round trip less at each opening | Measured: `me` starts only after `refresh` ends, 155 ms with an API of 150 ms, and Inicio waits for it | `RefreshHandler.cs`, `contracts/http`, `core/auth/` | Medium | An older app against a newer server, and the reverse | Keep `GET /me`; ignore the field | `open-measure.spec.ts` before and after |
| 7 | Choices stay visible in high contrast | 3 for who needs it on Windows | Measured with forced colors: theme choice, current day, current tab and most module icons vanish | `styles.css`, `tab-bar.ts`, `appearance.page.css`, `module-app-icon.ts` | Small | None outside that mode | Remove the block | Screenshot test with `forcedColors: 'active'` |
| 8 | The typing field of the PC says how to leave it | 2: Tab goes to the PC, only Esc leaves | Read: `onKeydown` in `live-keyboard.ts`; the field has only a name | `modules/pc/ui/live-keyboard.ts` | Small | None | Remove the text | Test of the description and of Esc |
| 9 | Know the real opening time | 3: every other number here is from a simulation | Read: `core/telemetry/` has five kinds, none of time | `core/telemetry/`, `ClientEventValidator.cs`, contracts | Medium | More rows; sample it, with route shape and ms only, on the own server | Sampling at 0 | Test of the validator; median by version |
| 10 | Save first the areas the person uses | 2: a shorter first install; after #2 it matters less | Measured: 293 files at install, for every account | `sw.ts`, `build-sw.mjs`, `sw-precache.ts` | Medium | An area never opened does not open without network until the rest arrives | Back to one list | Offline test of each area after the second stage |
| 11 | The package limit follows the real size | 1: a mistake that triples the app is caught | Measured: 1.1 MB against 12 MB | `app-android.yml`, `check-apk.sh` | Small | A false alarm on a new library | Raise the number | `check-apk.test.sh` |
| 12 | The end of a rest reaches a locked iPhone | 3 for who trains with an iPhone | Read: no vibration there and no notice; S8 | New push part in the API, `sw.ts`, Ajustes | Large | See below | Remove the subscriptions | Real iPhone: delay of 20 notices |

**Limits of #12.** The notice would pass through the push service of the browser, so it needs a yes of the owner first. It
would carry a fixed text with no name, exercise or account, start off, and be asked for by the person. A server that sleeps
or a late notice makes it useless: measure the delay with a page of test before building it.

### What an iPhone cannot do, and the best answer

| Missing | Answer |
|---|---|
| Vibration | The rest card and the text for the screen reader (exists) |
| Notice with the screen locked | The workout can keep the screen on (exists, S8: 18.4); then #12 |
| Sending the queue in the background | It is sent on opening, on return and when the network comes back (exists) |
| TV control without the PC, volume keys | None in a web page: the page needs the PC or the server |

## Already done, not proposed again

- Update without a reload in the middle of use, the hashed files of older versions kept on the server, and six downloads at a
  time at install.
- Areas loaded ahead by last use, and never with data saving on or on a slow network.
- R8 on, a splash with the color of the page, shortcuts, edge to edge, and cookies written on pause.
- Event streams closed two minutes after the page is hidden; timers of the workout stopped with it.
- Columns with a maximum width on large screens; safe areas and the keyboard height in one place.

## Looked at and refused

| Idea | Reason |
|---|---|
| `startUpWebView` in `Application` | The WebView is the first thing the app shows, the case where S4 promises nothing |
| Baseline Profile now | The app is installed from the site, not from Google Play (S5), and most of the wait is the page. Measure first with `Android app speed`, `compare` |
| Preconnect or prefetch at start | The page is asked for at once, so there is no second to gain, and the worker controls it (S6) |
| Navigation preload in the worker | Measured: 209 ms without and 208 ms with it, 15 openings each, worker stopped before each one and page at 200 ms. The worker starts in 8 ms there; on a slow phone it is a hypothesis for `Android app speed` |
| Compression dictionaries | Not on the iPhone (S8), and #2 solves the same cost for everyone |
| Opening Inicio before the session is confirmed | Shows an account that may have been closed; #6 takes part of the wait without that |
| Bundling the site inside the app | Each fix would wait for an installation, and the origin of the cookies would change |
| Sound at the end of a rest | The code states as a decision that it never plays sound |
| Native iPhone app | A second app to build, sign and keep, for the few gaps in the table above |
| Push in the Android app through a third party | The alarms of the phone already give both notices, without network |

## First three, as requests

### 1. The back gesture goes back inside the Android app

> In `apps/mobile`, the back gesture and button leave the app from any screen, because nothing registers an
> `OnBackPressedCallback`. Register one in `MainActivity.onCreate`, after `super.onCreate`, with no new plugin.
>
> In this order: (a) with a dialog open in the page, close that dialog as Escape does; (b) otherwise, if `canGoBack()`, call
> `goBack()`; (c) otherwise leave, as today. A dialog that refuses to close stays. The site answers (a) with a small function
> in `core/native/`; when it is missing or does not answer in 300 ms, go on to (b). The page tells the app when a
> dialog opens or closes, and the callback is disabled when there is none and nothing to go back to, so that Android keeps
> its own animation. The offline page and the page that failed
> must not trap the person: from them, back leaves.
>
> Tests first: a JVM test beside `MainActivityStartTest` for (b), (c) and the missing function; a unit test in `core/native/`
> for (a). Then a test in `src/androidTest`: Inicio, TV, a sheet; three times back closes the sheet, returns to Inicio and
> leaves. Update `apps/mobile/README.md`. To undo: remove the callback.

### 2. An update downloads only what changed

> In `apps/web`, one changed word renames 202 of 231 files, because each file imports the others by their hashed names. Make
> each file import the others by a stable name and give the page an import map from the stable names to the hashed ones.
>
> Add a build step after `ng build` and before `build-sw.mjs`. The stable name of a file comes from the list of its source
> files (`ng build --stats-json`), never from its content. Rewrite static and dynamic imports, hash each file again from its
> new content, and write the map in `index.html` before the first module script. The served names must keep the shape that
> `PwaCachePolicy` in `PwaExtensions.cs` accepts, or the long cache is lost.
>
> The content policy has `script-src 'self'`, which blocks a map in the page. Allow exactly that one text, by its SHA-256
> computed from the served file at start, in `SecurityHeaders.cs`; never `unsafe-inline`. Copy the rule to
> `e2e/server/app-server.mjs`, and record the change in ADR 0014. The policy keeps every other rule.
>
> Before starting, check that the oldest supported iPhone has import maps (16.4); below it, stop and say so. Keep a switch
> that builds as today.
>
> Tests first: a script test that builds twice with one changed word in `shopping.routes.ts` and accepts at most 3 new names
> (today 202); the policy tests of the API; `e2e/update/`, `e2e/system/csp-strict.spec.ts` and one opening without network.
> Report the two totals in gzip. To undo: turn the switch off.

### 3. The app survives the end of the renderer and reopens where it was

> In `apps/mobile`, when Android ends the renderer of the WebView the whole app ends: `BridgeWebViewClient` of Capacitor
> answers `false` and `OfflinePageClient` in `MainActivity.java` does not override it. After the process ends in the
> background, the app also reopens at the start of the site.
>
> Save in `onSaveInstanceState` only the address of the page, and only when its origin is the one of the site; drop the
> fragment, which may carry a secret, and the query. On a restored start open that address, through the same check. A link,
> shortcut or share that arrives new still wins.
>
> Override `onRenderProcessGone`: return `true`, take the dead WebView out and destroy it, and rebuild the activity, at once
> when it is on the screen and otherwise on the return. After a crash (`didCrash()`) twice in one minute, open the packaged
> offline page, whose button tries again, instead of the same page.
>
> Tests first, in JVM: another origin and a fragment are never saved; a restored start opens the saved page; a new link wins;
> the second crash in a minute opens the offline page. On the emulator: load `chrome://crash` in Treino; the process stays
> and Treino opens again. A workout in progress is kept on the device and must be there. To undo: remove both overrides.

## Not measured, and how to

| Hypothesis | Test |
|---|---|
| Real opening on a phone | `node tools/app-speed.mjs --only cold,warm,return` in `apps/mobile`, phone by adb. Never with `first`: it removes the app |
| The server compresses the files; the API code has no compression, so the host would have to | `curl -sI -H 'Accept-Encoding: br' <site>/main-<hash>.js` |
| Battery of an open TV remote | `adb shell dumpsys batterystats --reset`, 30 min, then read it, with 60 s and with 15 min in #5 |
| Back leaves the app on a phone | Request 1, device test, run before the change |
| Opening and update on an iPhone | Web Inspector with the phone by cable; Linux has no Safari |
