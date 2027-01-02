# Building, testing and delivering: study

What the checks cost today, what primary sources say, and twelve improvements ranked so that each can be built alone.
Nothing here changes a workflow, a test or the product.

Times come from the Actions API, read on 2026-12-27: the last 20 finished runs of each workflow, unless another number
is given. "Job minutes" are the sum of the jobs of a run; "wall" is what a person waits. Local figures were taken on 4
processors and 16 GB, the size of the hosted Linux runner [S5]. A figure marked _hypothesis_ was not measured and names
what would prove it.

## Today

1. `.github/workflows/ci.yml` picks jobs by path (`changes`) and joins them in `ci-ok`: wall 11.4 min median, 28.6 max; 15.4 job
   minutes median. `web` takes 8.8 min (7.4 are unit tests), `e2e-smoke` 7.0, `agent` 2.5, `api` 2.8.
2. API integration (`.github/scripts/api-partitions.json`, `run-api-tests.sh`): 15 named parts plus `rest`. The large parts take
   7 to 12 min; each spends about 75 to 135 s before its first test, then runs its classes in line on one Postgres container.
3. `agent-windows.yml`: the suite runs in 3 parts at the same time and a final `agent-windows` job checks their reports and the
   coverage together. It took 16.0 min median as one job; the same suite takes 2 min on Linux, without the Windows tests.
4. `codeql.yml`: five languages on every pull request and every `develop` push, 10 job minutes, whatever changed.
5. `nightly.yml`: 42 jobs, 306 job minutes, 56 min wall in the newest run. 18 of the last 20 scheduled runs were red, 13 of them
   with a red browser test. `nightly-gate.sh` asks for a green run before a release.
6. `deploy.yml`: image 2.0 min, migrations 2.0 min with the wait for that image, publication 0.8 min (medians). Little left to gain.
7. `contracts/scripts/generate.mjs` already generates the C#, Python and TypeScript types and the OpenAPI file.
   The `contracts-sync` job of `ci.yml` checks all of them when a pull request touches the contracts, the API or those types.
8. Jobs wait for a runner when several branches move: `dependency-review` runs for 0.1 min and waited 7.8 min (median of 10).
9. Tests: about 17,500 web unit tests in 936 files, 2,527 browser tests in each of two projects, 13,000 agent tests.

## What the sources say

- **Runners.** A free account runs 20 standard jobs at once; the rest wait [S1]. Every job removed shortens someone's queue.
- **Schedules.** `schedule` can be late under load, the start of every hour included, and queued jobs can be dropped [S2].
- **Web unit tests.** With isolation, the browser environment is created once per file. The `vmThreads` pool creates it once
  per worker and still gives each file a fresh context and `window`; the cost is a different realm and memory that is
  reclaimed less reliably [S3]. The memory limit and `vmForks` are the documented answers to the second point [S4].
- **Browser tests.** `--only-changed` follows the imports of the test files, is a heuristic, and the full suite must still run
  afterwards [S6]. The specs here open the built site and do not import its code, so a change in a page selects nothing;
  a map from folder to folder is needed. Caching the browsers is not recommended: restoring costs about as much as downloading [S6].
- **API tests.** Classes of one xUnit collection never run beside each other; different collections do, by default [S7].
- **Agent tests.** `loadfile` keeps a file whole on one worker; `worksteal` copes better with tests of very different length [S8].
- **Code scanning.** Path filters decide whether the workflow runs on a pull request, not what is analyzed once it runs [S9].

## Improvements

Ordered by benefit for the person divided by size. Details of the measurements follow the table.

| # | Improvement | Benefit | Evidence | Files | Size | Risk | Undo | Proof |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Check every generated contract again, inside `ci-ok` | A type that no longer matches its schema stops at the pull request | Off for 66 days, over 200 commits touched `contracts/`; the full check passes today | `ci.yml`, `contracts-sync.yml`, `workflow-queue.test.mjs` | Small | About 1.5 min on changes to the API or contracts | Revert | Edit one generated file: the check is red |
| 2 | Start the nightly earlier and run more parts at once | The result is ready before the day's merges, and a release waits less | Starts 5.5 to 8.2 h late; at most 11 jobs at once | `nightly.yml`, `plan-matrices.sh` and its test | Small | Other jobs wait while it runs | Revert, or set `NIGHTLY_MAX_PARALLEL` to 3 | Start time and wall of five nights |
| 3 | Run the web unit tests in the `vmThreads` pool | Each web pull request answers about 2 to 3 min sooner | 157 s against 339 s for the whole suite | `package.json`, two new files, `ci.yml` | Medium | Eight files need the current pool; memory | Restore the script | Same test count, both ways |
| 4 | Run `guards` and `agent-protocol` in the `api` job | Two jobs fewer on every API pull request | About 100 s of preparation for about 30 s of tests, twice | `ci.yml`, `plan-api-parts.sh` and its test | Small | `api` grows by about 1 min | Revert | Test names before and after |
| 5 | Run the browser tests of the module that changed | A broken page is seen in its own pull request, not by the nightly | Four tests stayed red for 5 or 6 nights | `ci.yml`, a new map and its check | Medium | Up to 10 min more for the TV module | Remove the job | Break a page: its job is red |
| 6 | Analyze only the languages a pull request changes | Up to four jobs and 8 min of runner time fewer | Five jobs run for a change in one language | `codeql.yml` | Small | A rule that requires all five results | Revert | A web-only pull request starts one analysis |
| 7 | Split each API part over several processes | Large API parts finish in about half the test time | 98 s against 219 s for 87 tests | `run-api-tests.sh`, `api-partitions.json` | Medium | More memory; hidden timing bugs | One process again | Same total of tests, five runs |
| 8 | Name the red and unstable tests in the nightly alert | One look tells new from old and real from random | 28 of 34 red tests were red on one night only | `nightly.yml`, a new script and test | Medium | A longer comment | Revert | Fixture reports in the script's test |
| 9 | Split the Windows suite into two jobs | An agent pull request waits about 8 min less (_hypothesis_) | 16 min; the slowest 30 tests add up to 11 min | `agent-windows.yml` | Medium | A required test left out of both halves | Revert | Union of both reports equals today's |
| 10 | Build the site once for the nightly browser parts | About 9 runner minutes less per night (_hypothesis_) | 19 parts each build the same site | `nightly.yml`, `playwright.config.ts` | Small | Artifact transfer | Revert | Job minutes of three nights |
| 11 | Replace the `grapheme` package | One unmaintained package less in the agent | Last release in 2020-03 [S10]; one call | `tray_model.py`, `pyproject.toml`, `uv.lock` | Small | Emoji cut differently | Revert | Current tests plus joined emoji |
| 12 | Generate the tables that are copied by hand | A rule changes in one place for the web, the agent and the phone | 353 lines copied; a test reads Python and Java as text | `contracts/`, `generate.mjs`, the consumers | Medium | A generated file edited by hand | Revert | Change the source: both sides follow |

### Measurements behind the table

**1. Contracts.** Built as the `contracts-sync` job of `ci.yml`. Before it, a workflow of its own, `contracts-sync.yml`, last ran
on 2026-10-22. The `contracts` job of `ci.yml` checks only the Python
models of the screen channel, and an API test checks only the OpenAPI file. `npm --prefix contracts run check` was run
on `develop`: every generated file matches (144 s here, 1.1 min in its last runs). Most of the time goes to starting the
Python generator once per schema, so a later change can start several at once.

**2. Nightly.** The schedule says 06:00 UTC. The last ten runs started between 11:28 and 14:12, median 12:50. The other
schedules of the repository are 6 h or more late too, although they do not use the start of the hour, so changing the
minute is not enough. In the newest run the last browser parts waited 44 min for their turn. The sum of its jobs divided
by 19 runners is 16 min, the lower limit; 25 to 30 min is a _hypothesis_ until it runs.

**3. Web unit tests.** One full run each, Node 22.24, Vitest 5.1.2, 4 workers, isolation requested in both:

| | Test run | Whole command | Files | Failures caused by the pool |
| --- | --- | --- | --- | --- |
| Today | 339 s | 387 s | 936 | none |
| `vmThreads` with a small setup file | 157 s | 207 s | 936 | 8 files |

This was tried before and dropped, because 9 files failed and Vitest sets `isolate` to false for this pool. Both points
were checked. That flag only means the worker is reused: a probe of four files on one worker, each leaving a `window`
property, a module variable, a DOM node and a storage entry, started clean every time, and failed in three of four with
isolation really off. Of the failures, `crypto` and `performance` are solved by the setup file. The rest redefine
`location` or `window`, need `ReadableStream` or load a module the pool cannot, and stay in the current pool. A second
start costs about 25 s. Peak memory was not measured.

**4. Small API parts.** Built in the `api` job of `ci.yml`. `guards` runs 57 tests in 26 to 30 s after 92 to 130 s of
preparation; `agent-protocol` runs 425 in about 30 s after 73 to 108 s. The `api` job has already compiled the whole
solution, and it runs whenever a part is chosen. One slow preparation made `agent-protocol` last 17.6 min, the longest
job of the sample.

**5. Browser tests.** From 2026-12-16 to 2026-12-21 the same landing page tests were red every night, and one training
and one TV test five nights each. None of those files is in `e2e-smoke.json`. Of the 34 tests red in scheduled runs, 18
were red in Chromium. Time per folder in Chromium on 2 workers: `tv` 9.9 min, `pc` 7.1, `training` 5.6, `auth` 2.7, all
others 2 or less. WebKit takes about twice as long. How many failures came from the module of the same folder is not
known: for each red test, compare the commits between its last green and first red night with the map.

**6. Code scanning.** Built as the `languages` job of `codeql.yml`. Medians: C# 3.8 min, Java and Kotlin 2.7, JavaScript
and TypeScript 1.8, Python 1.1, workflows 0.7. Pushes to `develop` and the weekly run keep all five, so no analysis is
lost.

**7. API parts.** Four classes, 87 tests, PostgreSQL 16 instead of 18, one shared server: 219 s in one process and 98 s
in four at once. The single process had one failure in a test that passed in the other run (a disposed service
provider), so timing already matters today. Databases already come from a template (`PostgresFixture`), so that gain is
taken. Separate processes are safer than parallel collections: the fixture clears every connection pool and drops the
databases of earlier tests, assuming a line. `PcControlTests` is 85% of its part and must be divided into classes first.

**8. Unstable tests.** Each part writes its own summary with the tests that passed on the second try, but nothing joins
them, and the alert names only jobs. Of the 34 tests, 28 were red on one night, one on three, one on four, two on five
and two on six.

**9. Windows.** The slowest tests wait for real PowerShell processes, up to 76 s each, and `--dist loadfile` keeps each
file on one worker. Done in 3 parts: `.github/scripts/agent-windows-parts.mjs` splits the files by the seconds of
`agent-windows-weights.json` (a new file enters a part by itself) and fails the run unless every file ran in exactly one.

**12. Copies.** `shopping-categories.data.ts` repeats `contracts/shopping/categories.json`; a test compares them.
`apps/mobile/tests/tv-rules.test.mjs` compares the TV keys and link schemes by searching the Python and Java text. The
TV control exists in about 12,300 lines of Java and 23,200 of Python; only the tables should be shared, not the logic.

## Looked at and refused

- **Already done:** package caches for npm, NuGet, uv and Gradle; cancelling the older run of a pull request; one waiting run for
  `develop`; reusing a green run for the same tree in a deploy; databases from a template; one retry for browser tests; a 7 day
  wait for new package versions; the image layer cache.
- **Turning isolation off in the web tests:** the fastest option in the source, but these tests share state when it is off.
- **`happy-dom`:** cheaper than `jsdom` [S3], but another imitation of the browser for 17,500 tests; row 3 gains more for less.
- **More retries, or skipping unstable tests:** hides the defect. Row 8 makes it visible instead.
- **Caching the browsers of Playwright:** not recommended by its documentation; the install takes 0.5 min.
- **Compiling the API once and passing it to the parts:** compiling took 56 s here, but every part would wait for another job to
  build and upload 140 MB. It saves runner minutes, not waiting time; look again after row 7.
- **Larger or self-hosted runners:** the first is paid; the second runs the code of a public repository on a machine of the owner.
- **Moving the path rules to a monorepo tool:** four languages would need new configuration to repeat what `changes` does.
- **Deleting unused code in bulk:** Knip without configuration lists 193 exports and 9 files, but also reports the service worker
  and the packages it uses. Vulture at 80% shows only parameters of interfaces. No clear dead module was found.
- **Newer generators:** `quicktype` 27 and `json-schema-to-typescript` 17 were published on 2026-12-26, inside the 7 day wait.
  Dependabot will offer them.

## The first three

### 1. Check every generated contract in CI

Built: the job is `contracts-sync` in `.github/workflows/ci.yml`.

> In `.github/workflows/ci.yml`, add a job `contracts-sync` with the steps of `.github/workflows/contracts-sync.yml`: .NET from
> `apps/api/global.json`, Node 24, uv with Python 3.14, `npm --prefix contracts ci`, `npm --prefix contracts run check`. Give it its own
> output in the `changes` job, with these paths: `contracts/**`, `apps/api/**`, `apps/web/src/app/core/api/**`,
> `apps/agent/src/uniover_agent/contracts/**` and `.github/workflows/ci.yml`. Add it to `needs` of `ci-ok`. Remove the old
> workflow file and its cases in `.github/scripts/workflow-queue.test.mjs`; correct the name in `contracts/README.md`. Ask first
> why the old workflow was switched off, and keep its reason solved. Keep the `contracts` job. Done when: a pull request that edits
> one line of `apps/web/src/app/core/api/generated/schema.ts` is red in `contracts-sync` and in `ci-ok`; without that edit both
> are green; a pull request that touches only a page of the web app skips the job.

### 2. Start the nightly earlier and run more parts at once

> In `.github/workflows/nightly.yml`, change the schedule from `0 6 * * *` to `17 21 * * *`. The platform starts it 5.5 to 8 hours
> late, so it should begin between about 02:45 and 05:30 UTC; write that in the comment. Change the default of
> `NIGHTLY_MAX_PARALLEL` from 3 to 7, in the workflow and in `.github/scripts/plan-matrices.sh`, and update
> `plan-matrices.test.sh` first, so that it fails before the change. Seven API parts, seven browser parts and the five other jobs
> are 19 of the 20 that may run at once. If the repository variable is set, ask the owner to remove it. Do not change the tests,
> the limits of time or the release gate. Done when: the script's test is green, and the next five scheduled runs show their
> start and wall time in the pull request, against 12:50 UTC and 56 min today. If deploys wait for a runner, use 5.

### 3. Run the web unit tests in the `vmThreads` pool

> In `apps/web`, make `npm run test:ci` run two commands, one after the other. The first runs every unit test except eight files with
> `ng test --no-watch --isolate --runner-config <file>`, where the file sets `pool: 'vmThreads'` and a `vmMemoryLimit` that fits four
> workers in 16 GB. It also loads a setup file that defines `crypto` from `node:crypto` (`webcrypto`) and `performance` from
> `node:perf_hooks` on `globalThis`. The second runs the eight files as today: `auth-api`, `module-launch-home`,
> `pwa-update.auto-apply`, `pwa-update.service`, `sw-precache`, `instagram-export-zip`, `video-inbox.page` and `zip-reader` (all
> `.spec.ts`). Keep both lists in one place, and fail when a listed file does not exist or when the two runs together do not cover
> every spec file. Add a permanent probe: two spec files that each leave a `window` property, a module variable and a storage
> entry, and expect none at the start; run them on one worker. If memory grows, compare with `vmForks`. Do not change
> `npm test`, the retries or the content of the other tests. Done when: the number of tests is the same as before, five runs
> in a row are green, and the pull request shows the time and the peak memory of the step before and after, on the runner.

## Sources

All opened on 2026-12-27. Documentation was read in the repository that publishes it, at the commit in the link.

- [S1] Job limits: [limits.md](https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/content/actions/reference/limits.md)
- [S2] Late schedules: [schedule-delay.md](https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/data/reusables/actions/schedule-delay.md)
- [S3] Vitest, performance (2026-12; 5.1.2 in use here): [improving-performance.md](https://github.com/vitest-dev/vitest/blob/6dcac14e55bd7143081a03f0d3fedf1c67d515e3/docs/guide/improving-performance.md)
- [S4] Vitest, pools: [pool.md](https://github.com/vitest-dev/vitest/blob/6dcac14e55bd7143081a03f0d3fedf1c67d515e3/docs/config/pool.md) and [vmmemorylimit.md](https://github.com/vitest-dev/vitest/blob/6dcac14e55bd7143081a03f0d3fedf1c67d515e3/docs/config/vmmemorylimit.md)
- [S5] Runner sizes: [supported-github-runners.md](https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/data/reusables/actions/supported-github-runners.md)
- [S6] Playwright in CI (2026-12; 1.66 in use here): [ci.md](https://github.com/microsoft/playwright/blob/08ed21cb8b9bf5257839baf867acffcb5a1e2ad4/docs/src/ci.md)
- [S7] xUnit v3 4.0, parallel tests: [running-tests-in-parallel.md](https://github.com/xunit/xunit.net/blob/b036f1015c9575d93bda073a9b5036abe2b6fd84/site/docs/running-tests-in-parallel.md)
- [S8] pytest-xdist (2026-12; 3.9.0 in use here): [distribution.rst](https://github.com/pytest-dev/pytest-xdist/blob/a0764f3e6c86183a5549b040295ba0e8b326e087/docs/distribution.rst)
- [S9] Code scanning options: [workflow-configuration-options.md](https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/content/code-security/reference/code-scanning/workflow-configuration-options.md)
- [S10] Package index: [grapheme](https://pypi.org/pypi/grapheme/json)
