# App parity check

The Android app is the live site inside a WebView. This check proves it: it opens the published, signed APK in an
Android emulator and the same pages in a mobile Chromium, and fails when they differ. It runs every day, after each
published APK and on demand (`.github/workflows/app-parity.yml`).

## What is compared

For each page of a setup:

| What | Rule |
|---|---|
| Final path, title, `theme-color`, commit from `/health/version` | equal |
| Scripts and stylesheets, chunks loaded on demand included | equal |
| Visible elements: tag, role, classes, text (times of day removed) | equal |
| Boxes of landmarks (`main`, `header`, `nav`, `section`, headings, `form`...) | within `--box-tolerance` px |
| Screenshots | reported and uploaded, never the verdict |

The browser copies the viewport, pixel ratio, system bar insets, language, time zone, color scheme and motion
preference that the app reports, uses the emulator's own Roboto font in the weights Android has, and adds the same
` UniOverApp/<version>` token to its user agent. A difference is therefore a difference in what is shown, not in the
device.

A page is read when it is still: no animation that ends is running and two readings are the same.

It must also have ended its loading on demand. After the first screen has its answers, the site loads the code of the
other areas in idle time, one area at a time. So a reading counts only when no script, stylesheet or unanswered call is on
its way and the page has had idle time, on both sides. Above `--loads-ms` the run fails and names what was still loading.

A still and idle page may yet ask for a file: the site loads its notices after an answer of the app, which is no request.
So each side of a page tells the other which scripts and stylesheets it has, and a side that lacks one keeps reading until
it has it too. A file that a side does not get within `--loads-ms` is reported as a difference.

The run fails too when the app opens anything other than the site (its offline page, for example).

## A deploy in the middle

The site is published many times a day, and two versions are not comparable. Each side reads `/health/version` before it
opens a page and after it has read it. When these four answers are not one commit, the page was not compared: the check
waits until the site is stable, starts both sides again and reads there only the pages that the deploy caught. The report
says, for each one, the commits and that it was read again; the files are in `reading-2`, `reading-3`...

- Only a different commit repeats a page. A difference in the same commit is the result of the attempt, at once.
- The run accepts `--max-redeploys` of these new readings, all attempts together. Above it the run fails, without another
  attempt, and says that the site kept changing, not that the app is different.

## Setups

`setups.json` has the setups, and the workflow runs one job for each:

| Setup | Pages | Color scheme | Width |
|---|---|---|---|
| `public` (default) | 7 addresses, signed out | light | 360 CSS px |
| `signed-in-light` | the 16 signed-in screens | light | 360 CSS px |
| `signed-in-dark` | the 16 signed-in screens | dark | 360 CSS px |
| `signed-in-small` | the same, without the profile and the appearance | light | 320 CSS px |

`size` is the screen of the emulator in px; at the density of `emulator.sh`, 3 px are 1 CSS px. The run fails when the app
does not report the color scheme of the setup.

`lib/screens.mjs` says, for each signed-in screen, its address, what a person does there (start the workout, save a video)
and what has to be visible for the screen to count as open. To add one, put it there and in `signedInScreens`.

## Signed-in screens

They use sample data. There is no account, no secret and no write to the live service (`lib/signed-in.mjs`):

- **Answers.** Both sides get the page and its files from the live site, and every call to `/api/` from the same samples:
  the ones of `apps/web/e2e`, imported and never copied, plus the few reads of `samples.json`.
- **A call without a sample** fails the run and names the method and the path. So does an error answer, a call the
  interception did not see, or a write to any other address. Only `/health/version` is read from the live site, to compare
  the versions. A test names each module of the API that the site calls and that has no sample.
- **Service worker.** These setups run without it, on both sides: the one the first opening installed is unregistered, its
  caches are deleted, and none is installed after that. A worker can fetch by itself, and it serves the files of the
  site from its cache, where the interception does not see them. The `public` setup keeps it.
- **Native plugins.** The app has them and the browser does not. Both sides get the same stand-ins for `UniOverTv`,
  `UniOverWake`, `UniOverVolume`, `UniOverFiles`, `UniOverPhone`, `UniOverSchedule`, `UniOverRest` and `UniOverVacuum`,
  so what is compared is the screen. The robot vacuum is the one of `apps/web/e2e`, in its base. A test fails, by name,
  when the site reads a plugin without a stand-in; one that the site does not read yet is accepted.
- **Time.** Every load starts at the same instant (`FIXED_NOW`), close to the dates of the samples.
- **Tours** count as already seen.

The first opening of the app comes before all this and is the signed-out start page, as in `public`.

## Parameters

| `run.mjs` | Default | Workflow input |
|---|---|---|
| `--setup` (name in `setups.json`) | the first one, `public` | all of them, one job each |
| `--base` | `siteOrigin` of `../app.config.json` | `base` |
| `--retries` (extra attempts, each from a clean app) | `1` | `retries` |
| `--max-redeploys` (new readings after a deploy, in the whole run) | `3` | |
| `--box-tolerance` (px) | `2` | `box_tolerance` |
| `--screenshot-threshold` (0 to 1) | `0.2` | `screenshot_threshold` |
| `--sabotage` (the browser opens other pages: must fail) | off | `sabotage` |
| `--profile` (Playwright device) | `Pixel 7` | |
| `--settle-ms`, `--timeout-ms` | `1500`, `60000` | |
| `--loads-ms` (wait for the files loaded on demand, inside `--timeout-ms`) | `30000` | |
| `--package`, `--out` | `br.uniover.app`, `results` | |

`emulator.sh` also reads `DENSITY` (default 480, so that the widths in CSS pixels are whole numbers).
The workflow also takes `apk_tag` and `api_level` (the app's target; a test keeps them together).

## Test

```sh
npm ci
npx playwright install --only-shell chromium
npm test                          # comparison rules, setups and sample answers
APK=path/to/uniover-app.apk npm test   # also checks that the APK carries no web build
```

The `web` job of `ci.yml` runs these tests too, so a change of the site that needs a new sample or stand-in fails there.

The emulator runs in CI only. Each attempt uploads both page records, the screenshots and `report.md`.

## Not covered

The live PC screen, what the native plugins do, and native parts outside the page (splash screen, shortcuts, App Links).
