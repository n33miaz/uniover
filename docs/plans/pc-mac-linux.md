# PC agent for Mac and Linux

A plan, with no product code: what runs only on Windows today, what an agent and an installer for Mac and Linux need, the size of each
slice, and what can be signed for free.

Written on 1 January 2027, at commit `da87e9a`. **[measured]** was run on Linux x64 with 4 processors and Python 3.14. **[read]** comes
from this repository or from a page that was opened. **[search]** was seen only as a search result. **[hypothesis]** needs a real
computer: no Mac and no Linux desktop was used. The [ADRs](../../adr/README.md) win over this document if they differ.

## The answer in short

1. **The agent already starts on Linux, for the TV and not for the PC.** What is missing is the installer, the start at login, the
   supervisor and every `pc.*` part.
2. **Start with the TV and home devices, Linux first, then Mac.** It needs no screen or keyboard permission, and the app and the
   contracts need little.
3. **Control of the PC comes second, Mac before Linux.** A Mac has one interface for everybody; on Linux, Wayland asks the person for
   permission through each desktop.
4. **Linux costs nothing to sign. Mac has no free way without a warning or a Terminal command:** notarization needs the paid Apple
   program, 99 USD a year.
5. **Only Macs with Apple silicon.** The locked `cryptography` has no ready package for Intel.

## 1. What runs today

| Check | Result |
|---|---|
| `python -m uniover_agent.selfcheck` on Linux | Passes: code, contracts and configuration load (the tray is skipped) [measured] |
| `uniover-agent run` on Linux, not paired | Creates its folders and the lock, asks for pairing and ends [measured] |
| Agent tests on Linux, with the exclusions of `ci.yml` | 13,879 passed, 1,884 skipped, 3 expected failures, 235 s [measured] |
| `build_pc` on Linux | Returns nothing, so no `pc.*` capability is declared [measured] |
| Credential store on a Linux without a desktop | None found; the agent refuses to keep the token in plain text [measured, read] |
| Locked packages, ready to install on Python 3.14 | Resolve for Linux x64 and arm64 and for Mac arm64; refused for Mac Intel [measured]. `grapheme` is built on the spot: it is published only as source |
| Names of the system in the app and the API | Ready: `windows`, `macos` and `linux`, with the ⌘ and Super keys [read] |
| The `/conectar` page | Knows Mac and Linux, and says that there is no program yet [read] |

Not tested: pairing, a real TV, and anything at all on a Mac.

### What is only for Windows

| Part | Today | Mac | Linux |
|---|---|---|---|
| Installer, launcher, supervisor, uninstaller | PowerShell, C# and VBScript: about 11,700 lines with their helpers | New | New |
| Start at login | Scheduled task | LaunchAgent | systemd user service |
| Token | Credential Manager, through `keyring` | Keychain, same library | Secret Service, same library; needs an unlocked keyring |
| Update | The check, the download and the swap are in Python; the supervisor that restarts and goes back is `run-agent.ps1` | Python part reused | Python part reused |
| TV by network | Shared code | Shared, plus the local network permission | Shared |
| `adb` and `aapt2` | Downloaded for Windows only, with a check of the Windows signature | Other files, checked by a fixed hash | Other files, checked by a fixed hash |
| MAC of a TV, MAC of the PC, change of network | Windows calls; outside it, the `arp` program for the TV and nothing for the other two | New, small | New, small (`/proc/net/arp`, `/sys/class/net`) |
| Mouse, keyboard, media | `SendInput` | Quartz events | Portal on Wayland, XTEST on X11 |
| Screen | `ImageGrab` and the worker process | ScreenCaptureKit | Portal and PipeWire on Wayland |
| Volume, clipboard, power, notices | Windows calls | New, one adapter each | New, one adapter each |
| Files of the PC | Windows handles and known folders | New: the safety rules depend on those handles | New, same reason |
| Tray | Windows window and menu | Menu bar, `pystray` is a candidate | Optional: GNOME shows none without an extension [hypothesis] |
| Lock screen, before logon, UAC, hotspot, BitLocker | Windows services and calls | Out of this plan | Out of this plan |

The ports in `ports/pc.py` already separate the core from Windows. `composition/pc.py` does not: it refuses any other system and builds
the Windows adapters by name.

## 2. What each system asks for

### Mac

- **Permissions.** Mouse and keyboard need Accessibility, the picture needs Screen Recording, and the search for a TV needs Local
  Network. The person gives each one by hand. Since macOS 15 the system also asks again, from time to time, about programs that record
  the screen [[search][tidbits]].
- **Identity.** macOS recognises a program between versions by its signature. With an ad hoc signature a new version is another program
  and loses the permission [[read][tcc]].
- **Proposal: a small `UniOver.app` that never changes.** It only starts the supervisor, as `uniover.exe` does, and the update changes
  the Python code, not the app. If macOS gives the permission to the app and not to the Python inside, updates keep it. This is the main
  **[hypothesis]** of the plan: slice 4 tests it before anything is built on it.
- **Start.** A LaunchAgent of the user runs in the session and reaches the Keychain. No administrator.

### Linux

- **Wayland first.** GNOME 50 has no X11 session [[search][gnome]]. Mouse, keyboard and picture go through the `RemoteDesktop` portal,
  which shows a question of the system. A token avoids the question next time; it works once and each start gives a new one
  [[read][portal]]. There are reports of KDE asking again after a restart [[search][kde]], and the GNOME version that keeps the token
  was not confirmed.
- **Effect for the person.** After a restart, someone may need to click on the PC before the phone can control it. The app must say so.
- **Start.** A systemd user service, with no administrator. It begins at login; without login there is no keyring to read the token from.
  With automatic login the keyring can stay locked [hypothesis].
- **Promise.** Ubuntu LTS with GNOME first. Other systems with systemd may work, with no promise. No Flatpak or Snap: their isolation
  fights with `adb`, with the update and with the search in the network.

## 3. Installer

One short script for each system, `install.sh`, sharing the same steps and with no administrator:

1. Check the system and the processor, and say clearly when it is not supported.
2. Get `uv` at a fixed version, checked by a fixed hash, and install the locked packages.
3. Get the package of the last release and check its signed manifest ([ADR 0018](../../adr/0018-manifesto-assinado-do-agente.md)), as the update does.
4. Put everything in one folder: `~/Library/Application Support/UniOver` or `~/.local/share/uniover`. Today the agent uses
   `~/.config/UniOver` outside Windows, which is meant for settings only.
5. Register the start at login, open the pairing page and wait for the phone.
6. Leave an `uninstall` command that removes what it made and keeps the pairing, as on Windows.

The supervisor becomes a **new one in Python, for Mac and Linux only**: start, watch the heartbeat, restart, swap the version, go back
after three quick falls. `run-agent.ps1` has 2,867 lines and is proven on real PCs; Windows keeps it.

## 4. Signing for free

| Option | Cost | What the person sees |
|---|---|---|
| Mac: Developer ID and notarization | [Paid program][devid], 99 USD a year [search] | A normal first opening |
| Mac: app with an ad hoc signature, downloaded by the browser | Free | Blocked; [since macOS 15][seq] it must be allowed in System Settings > Privacy & Security [read] |
| Mac: own certificate | Free | The same block. It could keep the permissions between versions, which Apple does not confirm [search] |
| Mac: one command in the Terminal | Free | No block: `curl` does not mark the file as downloaded [[search][curl]]. Asks a person to paste a command |
| Linux: script and package, with SHA-256 and the signed manifest | Free | No warning of the system |
| Linux: own `apt` repository with a GPG key | Free | Needs administrator; only worth it if people ask |

Apple silicon refuses code with no signature at all; the free ad hoc signature is enough to run [[search][curl]]. Our Ed25519 manifest
protects the update on the three systems, but macOS does not know it: it does not replace notarization.

**Recommended:** on Mac, the Terminal command, with the text of the script one click away, and no payment until people outside the home
ask for it. Paying later changes the signature, so each person gives the permissions once more.

**Builds:** standard GitHub runners are free for public repositories, Mac included [search], and there is an arm64 image
[[read][runners]]. No Mac has to be bought to build. One is needed to test permissions: a runner has nobody to click on them.

## 5. Slices

Size is code and tests together, an estimate and not a promise. **Small:** one PR, up to about 400 lines. **Medium:** one or two PRs, up
to about 1,200. **Large:** three or more PRs.

| # | Slice | Done when | Size | Needs |
|---|---|---|---|---|
| 0 | Run the agent tests on a Mac runner, at night | The list of what fails on a Mac is known | Small | |
| 1 | ADR: systems, folder, supervisor, signing | Accepted by the owner | Small | 0 |
| 2 | Linux, TV and home: supervisor in Python, `install.sh`, start at login, uninstall | A clean Ubuntu installs, pairs, controls a TV, comes back after a restart, updates and goes back from a bad version | Large | 1 |
| 3 | `adb` tools, MAC addresses and change of network outside Windows | TV shortcuts work, and the TV is found again after its address changes | Medium | 2 |
| 4 | Proof on a real Mac: one app, three permissions, three updates | It is known if the permissions stay. If not, slices 6 and 7 wait for the paid signature | Small | A Mac |
| 5 | Mac, TV and home: `UniOver.app`, LaunchAgent, installer | The same list as 2, on a Mac | Medium | 2, 4 |
| 6 | Mac: mouse, keyboard, media, volume, power | The app controls a Mac, and names the permission that is missing | Large | 5 |
| 7 | Mac: screen and touch on the picture | The same drill of the Windows screen passes | Large | 6 |
| 8 | Linux: mouse, keyboard and screen by the portal | Works on GNOME, and the app says when the PC waits for a click | Large | 2 |
| 9 | Files, clipboard, tray | One PR for each, only if people ask | Large | 6 or 8 |

The `/conectar` page offers each system at the end of its slice 2 or 5, never before. It must say what that system does not do yet.

**First delivery: slices 0 to 3.** They give a useful agent, for TV and home, with no payment and no Mac. Stop there and measure use
before slice 6.

## 6. Risks and rules

| Risk | What to do |
|---|---|
| A change for Mac or Linux breaks Windows | New adapters in new files; `composition/pc.py` chooses by system. The Windows suite stays required |
| The app offers what the agent cannot do | The agent declares only what works. Slices 2 to 5 declare no `pc.*`, so the contract does not change |
| The update falls and nobody is near | Slice 2 is done only with the going back proven, in a drill like `upgrade-drill.ps1` |
| No keyring on Linux | The installer checks first and explains. Never fall back to plain text |
| Tests skipped on Linux hide a failure | 1,884 are skipped today. Each slice turns on the ones of its part |

[`install-update.md`](install-update.md) leaves the start at login on Mac and Linux out, because the agent was only for development
there. That stays true until the ADR of slice 1 is accepted.

## 7. What the owner decides

| Question | Recommended |
|---|---|
| Is it worth starting? | Yes, slices 0 to 3, if somebody has a Linux PC always on near the TV |
| Pay for the Apple program? | Not now; look again after slice 4 |
| Intel Macs? | No |
| A Linux without a desktop, such as a small home server? | Later: it needs another safe place for the token, and its own ADR |

[tcc]: https://developer.apple.com/forums/thread/795739
[devid]: https://developer.apple.com/support/developer-id
[seq]: https://developer.apple.com/news/?id=saqachfa
[curl]: https://developer.apple.com/forums/thread/706442
[tidbits]: https://tidbits.com/2024/08/19/apple-reduces-excessive-sequoia-permission-requests-shifts-to-monthly
[gnome]: https://www.ghacks.net/2026/03/20/gnome-50-releases-with-x11-session-support-removed-and-wayland/
[portal]: https://github.com/flatpak/xdg-desktop-portal/blob/main/data/org.freedesktop.portal.RemoteDesktop.xml
[kde]: https://bugs.kde.org/show_bug.cgi?id=480235
[runners]: https://github.com/actions/runner-images/blob/main/README.md
