# Installing, updating and healing the computer program: study

What exists on 27/12/2026 (version 0.90.0, commit `c1f64f1`), what the sources say, and twelve improvements that can each
be built alone. Nothing here changes a decision: where an ADR exists, the ADR wins.

"Measured" names how. "Hypothesis" was not measured and carries the test that would prove it.

## Today

1. `uniover.exe` (`apps/windows-installer/`, ADR 0039) carries the install script and the program, shows one QR code and
   makes one administrator request (`apps/agent/tools/install-windows.ps1`, `windows-permissions.json`).
2. The script finds or installs `uv`, which brings Python and the libraries of `uv.lock`; the environment is built twice, once to
   rehearse and once to use (`Test-Candidate`, `Invoke-Prepare`).
3. A scheduled task opens `launcher.ps1`, which watches `run-agent.ps1`, which starts the program and the tray icon through `uv run`.
4. The supervisor looks for a new commit every 10 to 12 minutes (`Schedule-NextUpdate`); the README still says 6 hours in one place.
5. An update is downloaded, checked, prepared in its own folder and rehearsed beside the running version
   (`adapters/self_update.py`). The swap writes one pointer, and waits for 60 s without use, at most 10 minutes.
6. Three early falls, a silent process or a critical check bring the previous version back and block the bad one.
7. Every 10 minutes six checks run, each safe repair at most four times a day (`core/self_care.py`, `adapters/self_care_checks.py`).
8. Background tasks that fall come back with a growing wait (`core/supervision.py`).
9. The result of an update reaches the app and the tray (`core/update_report.py`, `core/tray_model.py`).
10. The swap without downtime exists and is off until it meets the criterion in `apps/agent/README.md`.

One point for the owner.

### Measured

| What | Value | How |
|---|---|---|
| Download of one update | 30.5 MB | the address the updater uses, for `c1f64f1` |
| Part of it that is installed | 3.8 MB, of which 1.6 MB are tests | `git archive` limited to those paths |
| Installer | 2.46 MB | asset of release 0.90.0 |
| Libraries for Windows, 49 packages | 20.1 MB | sizes in `uv.lock`; one small package without a wheel is left out |
| `uv` 0.14.0 for Windows | 15.9 MB | size of the published wheel |
| Commits in 7 days that change the folder of the program | 277, of which 47 only tests, type stubs or README | `git log` of `develop`, 20 to 27/12 |
| Checks in 7 days that would find a version with real changes | up to 165 | the other 230 commits, grouped in 11-minute slots |
| Preparation on a clean Windows | 14.7 s, of which about 9 s are the two environments | job `windows-clean-pc`, fast network |
| Whole rehearsal of updates | approved in 763 s; longest gap in the swap without downtime 0.0 s | job `agent-update-drill` |
| Loading the code of the program | 0.40 s and 83 MB | Linux, Python 3.14, third run |
| Loading the code of the tray icon | 0.16 s and 42 MB | same |
| `uv run` kept open as a parent | 28 MB each, two of them | same, resident memory |

The 165 is a ceiling: it supposes a PC that is always on and takes commit dates as publication dates. At that ceiling a PC
downloads 5.0 GB a week and restarts the program 165 times, 5 to 15 s each according to the README.

Hypotheses, with the test for each:

- **Start time on a real PC.** The supervisor already writes it: search `partida:` in `logs\supervisor.log` and compare
  `connected_s` over ten sign-ins.
- **Memory on Windows.** Sum the private memory of every process of the installation, ten minutes after the sign-in, with
  `Get-CimInstance Win32_Process` for the list and `Get-Process` for the values.
- **Size of Python and of the TV tool on a first install.** Measure the received bytes of the network card before and after an
  install in Windows Sandbox.
- **Dialogs from download to the first remote view.** Count them in the same Sandbox. Expected: the browser, SmartScreen, one UAC.

## What the sources say

Each source below was opened in the repository that publishes it, at the commit in the link.

- **Reputation is per file when there is no signature.** "Unsigned files must build reputation anew with every update", and it can
  take weeks and hundreds of clean installs. There is no form to ask for a review.
  [SmartScreen reputation, 04/05/2026][smartscreen]
- **A signature no longer removes the first warning.** Extended validation stopped doing it in 2024. Only the Store has no
  warning, and it signs MSIX packages for free, worldwide; an EXE sent to the Store needs its own certificate.
  [Signing options, 20/04/2026][signing]
- **The low-cost signing service is paid, and for individuals only in two countries.** The free program for open source is for
  "qualifying open-source projects". [Signing options, 20/04/2026][signing]
- **Smart App Control blocks unsigned files without reputation**, not only those that came from the internet.
  [SmartScreen reputation, 04/05/2026][smartscreen]
- **The source archive is a `git archive` of the commit**, and for security releases are recommended over it.
  [Source code archives][archives]
- **Requests without sign-in are limited per address**, 60 an hour; an unchanged answer (304) is only free for signed-in requests.
  [Rate limits][limits], [Best practices][practices]
- **An immutable release locks its files and tag**, so every file must be attached while it is a draft.
  [Immutable releases][immutable]
- **Mature updaters send deltas of a package they keep**, and choose the full package when the deltas add up to more.
  [Velopack, deltas][velopack]
- **The catalog of winget needs an install without questions** and scans each program with several antivirus engines.
  [winget, manifest, 24/03/2026][winget-manifest], [winget, submission, 21/11/2024][winget-repo]
- **A packaged program shows one start entry per task it declares**, and once the person turns it off the program cannot turn it
  back on. [Desktop extensions, 07/05/2024][extensions]
- **`uv` can be installed at an exact version**, and in a chosen folder without touching the rest of the PC.
  [uv, installation][uv-install], [uv, installer options][uv-options]
- **Imports on demand** arrive with Python 3.15; the proposal reports 50 to 70% less start time for command-line tools and 30 to
  40% less memory in large programs. [PEP 810][pep]

[smartscreen]: https://github.com/MicrosoftDocs/windows-dev-docs/blob/b71781ecae073a85f8ed9bc032f6f23e9433e5c6/hub/apps/package-and-deploy/smartscreen-reputation.md
[signing]: https://github.com/MicrosoftDocs/windows-dev-docs/blob/b71781ecae073a85f8ed9bc032f6f23e9433e5c6/hub/apps/package-and-deploy/code-signing-options.md
[extensions]: https://github.com/MicrosoftDocs/windows-dev-docs/blob/b71781ecae073a85f8ed9bc032f6f23e9433e5c6/hub/apps/desktop/modernize/desktop-to-uwp-extensions.md
[winget-manifest]: https://github.com/MicrosoftDocs/windows-dev-docs/blob/b71781ecae073a85f8ed9bc032f6f23e9433e5c6/hub/package-manager/package/manifest.md
[winget-repo]: https://github.com/MicrosoftDocs/windows-dev-docs/blob/b71781ecae073a85f8ed9bc032f6f23e9433e5c6/hub/package-manager/package/repository.md
[archives]: https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/content/repositories/working-with-files/using-files/downloading-source-code-archives.md
[limits]: https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/data/reusables/rest-api/primary-rate-limit-unauthenticated-users.md
[practices]: https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/content/rest/using-the-rest-api/best-practices-for-using-the-rest-api.md
[immutable]: https://github.com/github/docs/blob/4810584fb4e8cbac9a162cda0bdcad0b35de0dea/content/code-security/concepts/supply-chain-security/immutable-releases.md
[velopack]: https://github.com/velopack/velopack.docs/blob/148e07f39ed5b0f5ae112b2aa9dfbea65c919435/docs/packaging/deltas.mdx
[uv-install]: https://github.com/astral-sh/uv/blob/26bb5c78b06c26b55bf29f766eeb5ab703ad0f1d/docs/getting-started/installation.md
[uv-options]: https://github.com/astral-sh/uv/blob/26bb5c78b06c26b55bf29f766eeb5ab703ad0f1d/docs/reference/installer.md
[pep]: https://github.com/python/peps/blob/e003f7d714e00bf9432f4caffe9b7f8e3a69282d/peps/pep-0810.rst

## Improvements, by benefit divided by size

Paths without a folder are in `apps/agent/`: `core/` and `adapters/` under `src/uniover_agent/`, scripts under `tools/`.

| # | Improvement and benefit | Evidence | Files | Size | Risk | Undo | Proof |
|---|---|---|---|---|---|---|---|
| 1 | **Leave the rest of the repository out of the download.** Each update falls from 30.5 to 3.8 MB, also for installed versions | Measured on a copy; the checks of the updater accept the smaller file | `.gitattributes` | Small | "Source code (zip)" of a release is no longer complete; a clone is | Remove the lines | Request 1 below |
| 2 | **Swap at most once a day by itself.** Up to 165 restarts a week become 7 | Measured ceiling; no such limit in the code | `adapters/self_update.py`, `config.py`, `tools/update-channel.json` | Medium | A fix arrives up to a day later, unless marked urgent | Set the interval to 0 | Request 2 below |
| 3 | **Say why an update failed and what to do.** Today the tray says "failed; see the log" and the app shows the technical reason | `status_summary` in `core/tray_model.py`; the installer already has these sentences (`Get-FailureSentence`) | `core/update_report.py`, `core/tray_model.py` | Small | A wrong cause misleads; unknown stays unknown | Revert | Request 3 below |
| 4 | **"Repair" in the tray menu.** The person starts the checks and reads the result, with no terminal | `diagnose --repair` exists only as a command; `MENU` has no such item | `core/tray_model.py`, `adapters/tray_controller.py`, `composition/maintenance.py` | Small | Pressed many times; keep the daily limit | Remove the item | Test: one click runs once and shows one line per check |
| 5 | **Skip versions that change only tests, stubs or README.** 47 of 277 commits | `keeps_installed_files` compares every file of the folder | `adapters/self_update.py` | Small | A file wrongly on the list delays a change; use a closed list | Empty the list | Test: a commit that only changes `tests/` downloads nothing; one that changes `tools/` does |
| 6 | **Own sentence for Smart App Control.** "Allow it in the antivirus" does not help there | Source above; error 4551 falls in `blocked` with the antivirus. That 4551 is this case is a hypothesis | `tools/install-windows.ps1`, `apps/web/src/app/modules/devices/download-help.ts` | Small | The person turns a protection off; the text must not suggest it | Revert | Windows 11 with the feature on: note the error and the screen |
| 7 | **One switch for "Start with Windows".** Turning the entry off in Task Manager hides only the icon, and a disabled task is turned on again by the repair | `Ensure-TrayShortcut`, `startup_task_check` | `core/tray_model.py`, `adapters/self_care_checks.py`, `tools/run-agent.ps1` | Medium | Someone turns it off and loses remote access; say so before | Turn the switch on | Test: with the choice off, the check passes and repairs nothing |
| 8 | **Prepare the environment once on install.** About 4 s of 14.7 in the job; more on a slow disk (hypothesis) | Job log; `Test-Candidate` throws its environment away | `tools/install-windows.ps1` | Medium | An editable install points to its folder; use the pointer layout of the updates | Revert | `clean-pc.ps1` shows one preparation; the update rehearsal stays approved |
| 9 | **Start the program without `uv` in between.** Two processes and about 56 MB less (Linux; Windows is a hypothesis) | Measured; `Start-Tray` and the main loop use `uv run` | `tools/run-agent.ps1` | Medium | Stopping a process tree relies on today's chain | Configuration key | Supervisor tests and the update rehearsal; list of processes before and after |
| 10 | **"Allow now" for a refused permission** (rest of issue 1044). The list and the single request exist; the pending item does not | No such action in the tray or the app; a refusal ends the subject | `tools/install-windows.ps1`, `core/tray_model.py`, web settings | Medium | A second request nobody asked for; only from a click | Hide the item | Test: refused once, the item appears; accepted, it goes away; no request without a click |
| 11 | **Bring a fixed `uv` with the installer.** One download and one point of failure less | The script tries winget and then the official installer; 15.9 MB measured | `apps/windows-installer/build.ps1`, `tools/install-windows.ps1` | Medium | Installer grows to about 18 MB; its version needs care | Go back to the search | `clean-pc.ps1` with the addresses of `uv` blocked still finishes |
| 12 | **Try a Store package.** The only free way with no blue warning | Source above | New folder; no change to the program | Large | Services, scheduled task and self-update may not fit; review by the Store | Do not publish | Local trial, nothing published: the package starts, pairs and lists what fails |

Order between them: 1 is worth most while 2 does not exist. With both, a PC goes from at most 5.0 GB to about 27 MB a week.
Number 5 matters less after 2. Number 12 starts with the owner, who must create the developer account.

## Already in the code

- Going back alone after a bad update, blocking it and not trying it again.
- A version that installs the same files is recorded without a download.
- Rehearsal of the new version before the swap, and a nightly rehearsal of every update path.
- One administrator request with the list shown before it; updates never ask for one.
- One name for the task, the start entry and the program, `uniover`.
- Bytecode prepared before the first start, and the start line with its times in the log.
- Plain sentences for no internet, no network and server down, in the tray; and for failures of the installer.
- Pictures of how to pass the browser and SmartScreen warnings, on the download page.

## Looked at and refused

| Idea | Reason |
|---|---|
| Free signing for open source | `LICENSE` says the code is not open source. It becomes possible only if the owner changes the license |
| Signing service, OV or EV certificate | Paid, and the warning stays until reputation grows |
| Self-signed certificate | Same warning as no signature |
| An installer whose bytes never change, to gather reputation | It needs hundreds of installs; release 0.90.0 had 4 downloads when read |
| winget | Needs an install without questions, and here the phone must approve; no source opened says it removes the warning |
| Binary deltas or another updater | After number 1 an update is 3.8 MB; a new format adds more risk than it saves |
| Downloading only the changed files | One request per file, and it leaves the check of the whole package |
| One self-contained executable | ADR 0039 already refused it: larger and with false alarms of antivirus |
| Imports on demand | Measured with the largest candidate, the library of one TV brand: 4 MB of 83 and no clear gain in time. Look again after Python 3.15 is adopted |
| Immutable releases | The installer is attached after publication (ADR 0039); an immutable release would refuse it. The order must change first |
| Turning on the swap without downtime now | The criterion asks for five swaps in a row on a real PC |
| Start entry on Linux and macOS | The program runs there only for development; control of the PC, tray and services are for Windows |

## The first three, as requests

### Request 1: smaller update download

The program updates itself with `https://github.com/<owner>/<repo>/archive/<sha>.zip`, the whole repository (30.5 MB), and uses
only `apps/agent` and `apps/web/public/icons/icon-192.png`. Add `export-ignore` rules to `.gitattributes` so that this file holds
only those paths and `LICENSE`. Do not leave out anything inside `apps/agent`, tests included: `verify_tree` compares the whole
folder with the commit and refuses a package with a file missing. A folder left out hides everything below it, so open each
level: `/* export-ignore`, `/apps -export-ignore`, `/apps/* export-ignore`, `/apps/agent -export-ignore`, and the same steps down
to the icon. Change nothing in the program.

Done when: a new test runs `git archive HEAD`, finds every file that `git ls-tree` lists in `apps/agent` plus the icon and the
license, and nothing else; the archive is under 6 MB; `apps/windows-installer/build.ps1` still builds; and, with the branch
pushed, the archive GitHub gives for that commit is also under 6 MB. That last item is the one not proven yet.

### Request 2: at most one automatic swap a day

The supervisor (`apps/agent/tools/run-agent.ps1`) looks for a version every 10 to 12 minutes and each new one restarts the
program. In `apps/agent/src/uniover_agent/adapters/self_update.py`, after the last successful swap, make an automatic check
answer "waiting" without downloading until `update_min_interval_seconds` has passed (new key in `config.py`, default 86400, 0 turns
it off). Three cases never wait: the person chose "Atualizar Agora"; the last result was a failure or a return to the previous
version; the commit is the one in a new optional key `update_now` of `apps/agent/tools/update-channel.json`, which the updater
already reads from `main` on each check. A clock that went back counts as "interval passed". Correct the "6 h" in
`apps/agent/README.md`.

Done when tests, seen failing first, cover: second version within a day not downloaded; the three exceptions; interval 0; clock
gone back; a file without `update_now` works as today. The update rehearsal (`tools/upgrade-drill.ps1`) needs interval 0 and must
end approved.

### Request 3: why the update failed, in plain words

When an update fails, the tray shows "Atualização: falhou; veja o registro" and the app shows the technical reason. In
`apps/agent/src/uniover_agent/core/update_report.py`, add a pure function that turns the stored reason into one of five kinds: no
internet, disk full, file blocked, server busy, unknown. Follow the groups of `Get-FailureKind` in
`apps/agent/tools/install-windows.ps1`. In `core/tray_model.py`, make `status_summary` show one sentence with what happened and
one with what to do, in Brazilian Portuguese. Always say that the version in use keeps working and that the next attempt is
automatic. For unknown, say it is unknown and point to "Ver Registro". Keep the technical reason in the log, and do not change
the contract with the API.

Done when: a test lists every message raised in `adapters/self_update.py` with its expected kind and fails if a new one is not
listed; the sentences fit the balloon of the tray; no address, path or name of a person appears in them.
