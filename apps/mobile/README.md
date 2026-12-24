# UniOver Android shell

A Capacitor app whose WebView opens the production site as its top-level page. Every web deploy is already the
new app: **the web build is never bundled in the APK**. The only page inside it is `www/offline.html`, shown when
the site cannot be loaded (no network, host asleep). It retries every few seconds and leaves as soon as the site
answers.

Because the page's origin is the site itself, cookies, the content security policy and the service worker behave
as they do in the browser. Capacitor documents `server.url` as a development option (live reload); here it is the
product design. What follows from that: the app needs the site to be reachable on first launch, and whatever the
site serves runs inside the app, so no Capacitor plugin should be added without reviewing that.

## Layout

- `app.config.json`: the site origin.
- `capacitor.config.js`: app id, name, server settings and user agent token.
- `www/`: the offline page. Do not copy anything else here (a test fails).
- `android/`: the native project. `MainActivity` opens App Links and shortcuts (TV, PC, Treino) inside the app and
  serves the offline page's files, which Capacitor does not serve when `server.url` is set.

## Saving files

A WebView ignores blob downloads, so `FilesPlugin` (`UniOverFiles.save`) writes the files the site builds. Capacitor
exposes it to the site's origin and the packaged offline page only; on a WebView too old to restrict that, the
plugin refuses to save. From Android 10 the file goes to Downloads; on 8 and 9 it goes to the app's own folder and
the share sheet opens. No permission is requested.

## Volume buttons

A page cannot receive the phone's volume buttons, so `VolumeKeysPlugin` (`UniOverVolume.setEnabled`) hands them to the site
as `volumeKey` events while the page asks for them; the TV remote does, while it is visible and the TV is connected. It is
off by default and turns itself off when the page reloads or navigates away and when the app leaves the screen: the buttons
then change the phone's own volume. The bridge has the same limits as in `FilesPlugin`. A held button repeats at a bounded
rate, and a press belongs to whoever got its start until it is released. The person can turn this off in the TV page's menu;
the choice stays on the device. An app or a site without its half of the bridge works as before.

## TV remote without a PC

`UniOverTv` (package `tv`) lets the TV page control a TV of the current network from the phone. The screens are the
site's; the page decides who carries each command (ADR 0047) and the plugin says with `info()` what this app version can do.

- **Families.** `TvFamily` is the interface of one protocol: search, pairing, session, commands. `tv/androidtv` is complete
  (Remote v2, ports 6466 and 6467). `tv/adb`, `tv/samsung` and `tv/roku` answer `unsupported` and are not offered.
- **What the page can ask.** `info`, `list`, `discover`, `pairStart`, `pairFinish`, `pairCancel`, `wake`, `key`, `text`,
  `launch`, `apps`, `openSettings`, `powerOff`, `forget`, and the events `tvState` and `tvPairing`. TVs are opaque ids; the
  one of a search expires. Keys, link schemes and settings screens are closed lists, compared with the agent's by
  `tests/tv-rules.test.mjs`. Every refusal is one of the codes in `TvError`, and nothing is logged.
- **Which devices.** Only another device of the private IPv4 network of the current Wi-Fi or cable connection, checked when
  each connection is made. Under a VPN there is no TV control.
- **Pairing.** The phone has its own key and shows up on the TV as `UniOver Phone`. The code of the screen proves
  the certificate of the TV, and every session has to show that same one. A TV that changes its address is paired again
  and stays the same TV.
- **Sending.** One thread per TV. A key that waited too long is dropped, a connection found closed is opened again before
  the first byte, and a command that may have reached the TV is never repeated. Hidden, the app sends nothing.
- **Permission.** From Android 17 on, `ACCESS_LOCAL_NETWORK` is asked by "add TV" and by the first remote opened, after one
  line that says why.

## Sharing into the app

The app is in the Android share sheet for plain text. `MainActivity` opens the site's own share page, the one the web
manifest declares as `share_target`, with the shared title and text; a text that is only a link goes as `url`.
`ShareRules` treats the share as untrusted: other types, files and extras are ignored, each field is cut at the web
limit and encoded, and the address is always on the site origin. The JVM tests compare the path, the parameter names
and the limit with the web sources.

## Test and build

```sh
npm ci
npm test
```

The APK is built in CI, not on developer machines: `npm ci`, `npm run sync` (copies `www/` and the resolved
config into the Android project) and then Gradle in `android/`. `versionName` comes from the repository `VERSION`
file. `versionCode` is that version times 2,000 plus the `appBuildNumber` Gradle property (the workflow run number),
so a later build never has a lower code. `./gradlew testReleaseUnitTest` runs the JVM tests. CI runs them
before the build and fails when none ran.

Release signing uses `UNIOVER_APP_STORE_FILE`, `UNIOVER_APP_STORE_PASSWORD`, `UNIOVER_APP_KEY_ALIAS` and
`UNIOVER_APP_KEY_PASSWORD` (Gradle properties or environment variables). Without them the APK is signed with the
debug key.

## Parameters

| Parameter | Default | Where |
|---|---|---|
| Site origin | `https://uniover.onrender.com` | `app.config.json` (`siteOrigin`) |
| App id | `br.uniover.app` | `capacitor.config.js`, `android/app/build.gradle` |
| User agent token | ` UniOverApp/<VERSION>` | `capacitor.config.js` (`android.appendUserAgent`) |
| Passkeys in the WebView | `true` | `android/app/src/main/res/values/bools.xml` (`passkeys_in_webview`) |
| Largest file saved from the site | 20 MB | `NATIVE_SAVE_MAX_BYTES` (web) |
| Share page | `/videos/compartilhar` | `ShareRules.SHARE_PATH`, same as `share_target` in the web manifest |
| Longest shared field | 4096 characters | `ShareRules.MAX_FIELD_LENGTH`, same as `MAX_SHARE_PARAM_LENGTH` (web) |
| Shortest time between two events of a held volume button | 250 ms (100 to 2,000) | `VolumeKeys.DEFAULT_REPEAT_MS`; the page may send `repeatMs`, and the TV remote sends its `repeatIntervalMs` |
| Volume buttons control the TV | on | switch in the TV page's menu (`HARDWARE_VOLUME_KEY` on the device) |
| Where the key TVs know the phone by is kept | `keystore` (or `wrapped`, a software key encrypted on disk) | `tv_key_mode` in `android/app/src/main/res/values/strings.xml`; changing it needs a new pairing |
| Limits of the TV remote: search 8 s and 10 s apart, 5 pairing starts in 10 min, 15 s for a handshake or for the pairing messages on each side of the code, 20 state changes per second, app name of 255 characters, 12 keys per second, queue of 6, key age 1.5 s, close 30 s after hiding | as listed | `TvLimits` |
| Build number | `0` | `-PappBuildNumber=<n>` (Gradle property) |

Changing the origin also means updating the three addresses in `android/app/src/main/res/xml/shortcuts.xml`
(Android accepts only literals there; the tests point out the mismatch). Changing the app id also means updating
`shortcuts.xml` and the Java package.

## Not covered yet

- The TV remote was not tried on a phone with a real TV: the same certificate on the pairing port and on the remote
  port, the TLS handshake with a Keystore key, the PC and the phone paired at the same time, the Android 17 permission, the search on real Wi-Fi, the key delay and waking from standby.
- App Links are only verified once the site publishes `/.well-known/assetlinks.json` for the signing certificate.
- Passkeys inside the app need that same file, plus a WebView version with web authentication support.
  Android identifies an app to the server by its signing certificate (`android:apk-key-hash:<hash>`), not by the site
  address: if a passkey is refused only inside the app, add that origin to the API's
  `Modules:Identity:Passkeys:Origins`.
