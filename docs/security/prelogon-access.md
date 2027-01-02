# Access before the first sign-in: threat model

Security requirements for option B of [ADR 0046](../../adr/0046-acesso-antes-do-primeiro-logon.md), built in the parts
listed in the [implementation plan](../plans/prelogon-access.md). If this page and the ADR differ, the ADR wins.

**Status: in development, off by default.** The API, the PC and the page are in the code; the mode is not offered before
the check on a real PC (test 13). The tests named here are the ones each part must deliver; a part is complete only when
its rows pass. What is already verified in the product is in the [security overview](overview.md).

## Scope

The mode lets the person who paired a PC see its Windows sign-in screen on the phone and type on it, after a restart or
a power cut, while nobody is signed in. These four points are fixed by the decision:

- it is off by default, and only an explicit choice on the PC turns it on;
- every connection needs a passkey confirmation on the phone;
- a connection reaches the sign-in screen and nothing else;
- it ends when anyone signs in to Windows.

The lock screen of a signed-in user is outside this page and keeps the rules of
[ADR 0036](../../adr/0036-controle-e-tela-no-desktop-seguro.md) and
[ADR 0041](../../adr/0041-confirmacao-para-agir-na-tela-de-bloqueio.md).

## What is protected

| Asset | Requirement |
|---|---|
| Windows password or PIN | Goes only through the direct channel; never stored, logged or sent to the API |
| Sign-in screen: image and input | Available only to a connection whose proof the helper accepted |
| User session: files, commands, TV, clipboard, sound | Never reachable through this mode |
| Proof signing key | Stays in the API; the PC holds only the public keys, in `unlock.json` |
| `unlock.json` | Written only by administrators and `SYSTEM`; without a valid file the mode does not open |
| Network component credential | Used only for this channel; the API stores a hash; revoking the PC invalidates it |
| `SYSTEM` privileges | Stay in `UniOverDesktop`, which has no network; the helper runs without them |
| Audit trail | Records every approval and refusal, without typed text, proofs or keys |

## Who may do what

| Who | May | May not |
|---|---|---|
| Account that paired the PC | Ask for a connection and confirm it with the passkey | Skip the confirmation, use it twice or use it for another connection |
| Any other account, including an administrator of the app | Nothing in this mode | Receive a proof |
| Administrator of the PC | Install, turn on, turn off and remove the mode | - |
| Standard user of the PC | Sign in as usual, which ends the mode | Turn the mode on or change its files |
| API | Check the passkey, sign the proof, relay the connection setup | Receive the screen or the typed text |
| Network component (`LocalService`) | Receive the phone and pass screen and input to the helper | Act before the helper accepts the proof |
| Sign-in helper (no privileges) | Answer state, proof, screen and input on the `Winlogon` desktop | Use the network or any other desktop |
| `UniOverDesktop` (`LocalSystem`) | Start the helper while nobody is signed in, and end it | Use the network |
| Presence service | Report whether the PC is on and has a session | Receive connections or talk to the helper |

## Trust boundaries

```text
phone  --1: HTTPS-->  API  --2: WebSocket opened by the PC-->  network component (LocalService)
phone  ==3: direct channel (screen and typing)==============>  network component
network component  --4: local pipe-->  sign-in helper  <--5: started by--  UniOverDesktop
```

| # | Boundary | What crosses it | Check on the receiving side |
|---|---|---|---|
| 1 | Phone to API | Connection request and setup, passkey confirmation | Account that paired the PC, single-use confirmation of that one connection, limits |
| 2 | API and network component | State, connection setup, challenge, proof, result | Credential of this component only; closed message formats |
| 3 | Phone to network component | Screen and input | Nothing passes until the helper accepts the proof |
| 4 | Network component to helper | State, challenge and proof, screen, input | Service identity of the caller, then the proof against the pinned keys |
| 5 | `UniOverDesktop` to helper | Start and end | Mode on, `unlock.json` valid, certain that nobody is signed in |

The helper makes the final decision about the proof. Approval by the API or by the network component never replaces that
check.

## Abuse cases

Each row is a requirement. **ADR** is the number of the required test in ADR 0046, and **Part** is the number in the
implementation plan. A row with more than one part needs the test of each one.

Test locations: `test_*.py` in `apps/agent/tests/`; `Prelogon*Tests` in
`apps/api/tests/UniOver.IntegrationTests/Devices/PrelogonAccess/`; `prelogon.page.spec.ts` in
`apps/web/src/app/modules/pc/pages/`; `npm run validate` checks the examples in `contracts/agent/examples/`;
`test-prelogon.ps1` in `apps/agent/tools/`. Part 10 also runs these cases through the real component and helper together,
in `test_prelogon_end_to_end.py`.

### Confirmation and proof

| ADR | Case | Required answer | Enforced by (part) | Test |
|---|---|---|---|---|
| 1 | Screen or input requested without a valid proof | Refused; only the state answers, without the desktop name or the monitors | Helper (6), network component (7) | `test_prelogon_helper.py`, `test_prelogon_service.py` |
| 2 | Proof made for another PC, expired or repeated | Refused | Helper (6) | `test_prelogon_proof.py` |
| 2 | Lock screen proof used here, or the reverse | Refused; each proof states its own purpose | Contracts (3), helper (6) | Vector `prelogon-proof.v1.json`, `test_prelogon_proof.py` |
| 2 | Proof with a window longer than 120 seconds | Refused, not shortened | Helper (6) | `test_prelogon_proof.py` |
| 4 | Account that did not pair the PC, including an administrator of the app | No proof is issued | API (5) | `PrelogonApprovalTests` |
| 4 | Passkey confirmation used a second time | No proof is issued | API (5) | `PrelogonApprovalTests` |
| 4 | Passkey confirmation of another connection, PC or sign-in session | No proof is issued | API (5) | `PrelogonApprovalTests` |
| 5 | Connection that ends while it is being approved | No proof is issued | API (5) | `PrelogonApprovalTests` |
| 11 | Second connection while one is being set up | Refused as busy; the first one goes on | API (5) | `PrelogonApprovalTests` |
| 11 | Repeated attempts | Limited per account and per PC | API (5) | `PrelogonApprovalTests` |
| 11 | Any approval or refusal | One audit line for each | API (5) | `PrelogonApprovalTests` |

### When the mode is open

| ADR | Case | Required answer | Enforced by (part) | Test |
|---|---|---|---|---|
| 3 | `unlock.json` missing, unreadable or writable by another account | The mode does not open | Service rule (2), helper (6) | `test_prelogon_rules.py`, `test_prelogon_helper.py` |
| 5 | Someone signs in, on the PC or remotely | Connections close and the helper ends | Helper (6), network component (7) | `test_prelogon_helper.py`, `test_prelogon_service.py` |
| 5 | Request already queued when someone signs in | Not served | Helper (6) | `test_prelogon_helper.py` |
| 6 | Disconnected session, as in a user switch | Counts as signed in; the mode stays closed | Service rule (2) | `test_prelogon_rules.py` |
| 6 | Reading the sessions fails, even for one of them | Never counts as nobody signed in | Service rule (2) | `test_prelogon_rules.py`, `test_secure_desktop_win32_sessions.py` |
| 10 | PC revoked in the app during a connection | Connection closed, credential invalid | API (4), network component (7) | `PrelogonChannelTests`, `test_prelogon_service.py` |

### What a connection reaches

| ADR | Case | Required answer | Enforced by (part) | Test |
|---|---|---|---|---|
| 7 | Request other than state, proof, screen or input | Refused | Contracts (3), helper (6) | `npm run validate`, `test_prelogon_helper.py` |
| 7 | Any desktop other than `Winlogon` | Refused | Helper (6) | `test_prelogon_helper.py` |
| 8 | Another process, including the presence service, calls the helper | Refused before its request is read | Helper (6) | `test_prelogon_helper.py` |
| 8 | Agent or presence token used on this channel, or this credential used on their routes | Refused | API (4) | `PrelogonChannelTests` |
| 8 | Agent token asking for a new credential while one is in use | Refused; the installed component keeps its channel | API (4) | `PrelogonChannelTests` |
| 8 | Channel opened with a credential that a newer one replaced before it was used | Refused | API (4) | `PrelogonChannelTests` |
| 11 | More messages on the channel than its limit | The channel closes | API (4) | `PrelogonChannelTests` |
| 9 | Typed text in a log, audit line, error or API message | Never present | Contracts (3), API (5), network component (7) | `npm run validate`, `PrelogonApprovalTests`, `test_prelogon_service.py` |
| 9 | Typed text kept on the phone | Never kept | Web (9) | `prelogon.page.spec.ts` |

### Installation and real use

| ADR | Case | Required answer | Enforced by (part) | Test |
|---|---|---|---|---|
| 12 | Administrator request declined | Nothing changes | Installer (8) | `test_install_prelogon_script.py` |
| 12 | New install or update | The mode stays off until someone turns it on | Installer (8) | `test_install_prelogon_script.py` |
| 12 | Installation step fails | The previous state is restored | Installer (8) | `test_install_prelogon_script.py` |
| 12 | Removal | No service, rule, credential or file remains | Installer (8) | `test_install_prelogon_script.py` |
| 13 | Restart and power cut on a real PC | Sign-in from the phone works, the mode ends, the agent takes over | All parts, checked together (10) | `test-prelogon.ps1`, run on a real PC |

## How an ending takes effect

An approval ends when it is revoked, when it expires, when its connection closes or when someone signs in to Windows.

- **Typing:** the last check of the approval and the Windows call that types a batch run as one step, and ending the
  approval waits for that step. Once a revocation has finished, no batch follows it.
- **A batch Windows takes only in part:** the helper releases, in the same step, the keys and buttons that part left
  down. The remaining batches are not sent, and the phone is told that the command failed.
- **Screen, inside the PC:** an image goes to the network component in parts of up to 1 MiB, and the approval is checked
  before each one. If it has ended, the rest is not written and the connection closes.
- **Screen, to the phone:** every message on the screen channel has its own confirmation from the helper, and the next one
  is asked for only after it has left. A revocation can cross with one message already confirmed: at most one image
  fragment (16 KiB) or one notice. An answer that arrives after the connection ended is dropped.
- **Limits:** the confirmations of an approved connection have their own limit in the helper. They do not spend the
  typing limit. The network component counts every message of the phone (120 per second) and of the API (10 per second,
  with a reserve of 20) before it reads the contents; the excess is dropped. A phone that stops reading its answers loses
  the connection when 128 KiB are waiting. The API also counts the messages of each channel before it reads them
  (`MessagesPerMinute`, 120 by default), and closes the channel of a component that goes over.
- **A new credential:** the agent token is readable by the programs of whoever uses the PC, and the component's file
  only by administrators. So once a channel has opened with a credential, the API issues no other over it: the request
  answers 409, and reinstalling, updating or turning the mode on keeps the stored one. One that never opened a channel is
  replaced by the next request. The one in use ends when the access ends (account, permission or an invalid lock) or when
  the owner removes the PC. A PC that lost its file, as after removing the component, is removed and paired again.
- **Late work:** a request that ran out of time in the helper is cancelled. What is left of it in the queue neither types
  nor captures, and does not look at the pipe of its connection.
- **The place of the connection:** only one phone is served at a time. The network component also asks the helper about
  the open connection at each check (once a second), so a revoked approval frees the place even when the phone is idle.
- **Sign-in to Windows:** the helper reads the Windows sessions right before each batch. The approval ends when the
  helper sees the sign-in, not at the instant Windows records it; a batch checked between the two is still sent.

## What the design relies on

These are conditions of the design, taken from the ADR:

- **Windows protects the account.** The mode brings the person to the sign-in screen; the Windows password or PIN is
  still required. The text that offers the mode recommends a password on every Windows account.
- **The API is trusted** to sign proofs and to deliver the page where the password is typed, as in ADRs 0025 and 0041.
  The mode has its own API option, off by default.
- **The phone is protected by its own unlock.** The passkey may be on the same phone as the app.
- **Protected code stays protected.** The service, the helper and the network component run from a copy that only an
  administrator can update.

## Release conditions

- Parts that accept a connection start only after the helper works on a real lock screen and the passkey approval route
  works end to end on a real PC.
- The mode is not offered in a release before the check of test 13 passes.
- Every change to the network component, the helper or the service needs a security review.
- A change that adds a message, an operation or a process to this design adds its rows here in the same delivery.
