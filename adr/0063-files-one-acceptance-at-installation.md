# 0063. The files of the PC are accepted once, at installation

- **Status:** Proposed
- **Date:** 01/01/2027

Amends the rule that the files of the PC always ask at the PC: one question for each device about the files and another about the file manager. Everything else about the files stays, including item 4 of [ADR 0050](0050-compartilhar-o-pc-por-link.md): they belong to the account that paired the PC, never to somebody who received it.

## Context

Whoever installs the UniOver reads, in one place, what it will do on the PC, and accepts it once. The files were not in that list. The first use from the phone then opened a window on the PC that nobody had mentioned, and the first folder outside `Downloads\uniover` opened a second one. The person is often away from the PC at that moment, which is when the files are useful.

## Decision

1. **The installation says that the files are included and accepts them once.** The list names both powers and every folder. There is no second window and no second administrator request. When the request of Windows is refused, nothing is given and each device is asked about, as before.
2. **The acceptance is one record, the owner grant**, in `runtime\pc-files-grant.json`: the state, since when, how it was given, and the pairing (`api_url` and `agent_id`) it belongs to. Another pairing is no grant. It covers the files and the file manager.
3. **It only approves a device that is new.** No record in the list, no key, no refusal in either of the two lists, and only on a call that proves no key. Another key of a known device is asked about. A device with a key that proves none is refused. A device that the owner refused is asked about, even after the hour of the refusal. `pc_device_prompt` on, a list or a record that cannot be read: no grant.
4. **Each approval says where it came from.** `grant` or `asked`; the key that a device proves later takes the origin of its approval. What the grant approved can then be taken back without touching the answers of the owner.
5. **A list that is cut never makes a device new.** Both lists keep 200 records. A device that was refused, or that had a key, leaves a mark when it is cut; past 5,000 marks the grant ends and every new device is asked about.
6. **A new pairing starts without it.** Before the pairing is saved, the grant and everything that it approved are removed; if that fails, the pairing fails. The installer then gives it again, after its request is accepted. A pairing made by hand does not: each device is asked about until the files are turned on at the PC.
7. **A PC that is already installed gets it once**, on its first start after the update, without a window, unless the files were off. The record stays as the mark that this happened. Turning the files off, restarting or updating never gives it again, and a mark that cannot be read counts as used.
8. **It is said and shown.** One line in the log without names, one notice in the tray with the date and time, the date in the item of the tray, and one notice the first time that each new device uses it.
9. **It can be turned off at any moment**, in the tray, with `uniover-agent pc-files off` or from the app. Off takes the grant and what it approved, ends the open channel of the files and stops declaring `pc.files.v1`, with the agent running.
10. **Nothing remote turns the files on.** That is done at the PC: the command, or a window opened from the tray. The agent shows that window, not the tray, because only the process that injects the mouse and the keyboard of the app can keep them away from the answer.
11. **The app reads and turns off** through `pc.files.access.v1`, declared with the files on or off. These two routes ask for the account that paired the PC and for `pc:files`. They do not ask for the passkey, because neither gives access to a file.

`pc_files_owner_grant = false` brings back a question for each device.

## The trade-off

A stolen login of the owner, or a faulty API, now reaches the files with nobody at the PC. Before, somebody had to answer a window.

What remains:

| Protection | Against |
|---|---|
| `pc:files` and the account that paired the PC | Another account, a guest, a member of a shared PC |
| The passkey that opens a session of files, asked by the API | A stolen login; not a faulty API |
| A closed list of folders, and the Recycle Bin instead of deleting | How far any of them goes |
| The key bound to each device | Somebody else using the id of a known device |
| The notice of each new device, and the switch | A use that the owner did not expect |

The control of the PC, which the installation already accepted, reaches the same files through the screen. The grant makes this easier to do; it does not open a place that was closed to it.

## Options considered

| Option | Why not |
|---|---|
| Keep the two questions | They come when nobody is at the PC, and the installation does not announce them |
| Turn the question off (`ask_on_pc`) for the files | It also skips the check of the key and the refusals |
| One question for both powers | Still a window that the installation did not mention |
| Turn the files on from the app | A stolen login could undo the owner's choice |

## Consequences

- A phone that was allowed only for the received files is new to the file manager: with the grant it opens the other folders without a question. A phone that was refused in either list is not.
- An agent older than this one that saves the lists drops the origin of each approval. Those approvals then count as answers of the owner, and turning the files off does not remove them from the list. They are still worth nothing while the files are off.
- Editing `pc_files` by hand in `agent.toml` no longer turns the files on after they were turned off: the record decides. Use `uniover-agent pc-files on`.
- With the files off from the start of the agent, turning them on restarts it.
