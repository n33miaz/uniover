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

## Test and build

```sh
npm ci
npm test
```

The APK is built in CI, not on developer machines: `npm ci`, `npm run sync` (copies `www/` and the resolved
config into the Android project) and then Gradle in `android/`. `versionName` and `versionCode` come from the
repository `VERSION` file.

Release signing uses `UNIOVER_APP_STORE_FILE`, `UNIOVER_APP_STORE_PASSWORD`, `UNIOVER_APP_KEY_ALIAS` and
`UNIOVER_APP_KEY_PASSWORD` (Gradle properties or environment variables). Without them the APK is signed with the
debug key.

## Parameters

| Parameter | Default | Where |
|---|---|---|
| Site origin | `https://uniover.onrender.com` | `app.config.json` (`siteOrigin`) |
| App id | `br.uniover.app` | `capacitor.config.js`, `android/app/build.gradle` |
| User agent token | ` UniOverApp/<VERSION>` | `capacitor.config.js` (`android.appendUserAgent`) |

Changing the origin also means updating the three addresses in `android/app/src/main/res/xml/shortcuts.xml`
(Android accepts only literals there; the tests point out the mismatch). Changing the app id also means updating
`shortcuts.xml` and the Java package.

## Not covered yet

- App Links are only verified once the site publishes `/.well-known/assetlinks.json` for the signing certificate.
- Passkeys inside a WebView need that same file plus WebView web authentication support.
