# App parity check

The Android app is the live site inside a WebView. This check proves it: it opens the published, signed APK in an
Android emulator and the same pages in a mobile Chromium, and fails when they differ. It runs every day, after each
published APK and on demand (`.github/workflows/app-parity.yml`).

## What is compared

For each address in `routes.json`:

| What | Rule |
|---|---|
| Final path, title, `theme-color`, commit from `/health/version` | equal |
| Scripts and stylesheets, chunks loaded on demand included | equal |
| Visible elements: tag, role, classes, text (times of day removed) | equal |
| Boxes of landmarks (`main`, `header`, `nav`, `section`, headings, `form`...) | within `--box-tolerance` px |
| Screenshots | reported and uploaded, never the verdict |

The browser copies the viewport, pixel ratio, system bar insets, language, time zone, color scheme and motion
preference that the app reports, uses the emulator's own Roboto font and adds the same ` UniOverApp/<version>` token
to its user agent. A difference is therefore a difference in what is shown, not in the device.

The run fails too when the app opens anything other than the site (its offline page, for example).

## Parameters

| `run.mjs` | Default | Workflow input |
|---|---|---|
| `--base` | `siteOrigin` of `../app.config.json` | `base` |
| `--retries` (extra attempts, each from a clean app) | `1` | `retries` |
| `--box-tolerance` (px) | `2` | `box_tolerance` |
| `--screenshot-threshold` (0 to 1) | `0.2` | `screenshot_threshold` |
| `--sabotage` (the browser opens other pages: must fail) | off | `sabotage` |
| `--profile` (Playwright device) | `Pixel 7` | |
| `--settle-ms`, `--timeout-ms` | `1500`, `60000` | |
| `--package`, `--out` | `br.uniover.app`, `results` | |

`emulator.sh` also reads `DENSITY` (default 480, so that the width in CSS pixels is a whole number).
The workflow also takes `apk_tag` and `api_level` (the app's target; a test keeps them together).

## Test

```sh
npm ci
npm test                          # comparison rules
APK=path/to/uniover-app.apk npm test   # also checks that the APK carries no web build
```

The emulator runs in CI only. Each attempt uploads both page records, the screenshots and `report.md`.

## Not covered

Signed-in screens, the live PC screen, and native parts outside the page (splash screen, shortcuts, App Links).
