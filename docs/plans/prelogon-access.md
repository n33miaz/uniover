# Access before the first sign-in: implementation plan

Implements option B of [ADR 0046](../../adr/0046-acesso-antes-do-primeiro-logon.md). The ADR holds the decision and its
reasons; this plan only splits the work. If the two differ, the ADR wins.

## Fixed by the decision

- Off by default. Installing or updating never turns it on.
- Every connection needs a passkey confirmation on the phone, by the account that paired that PC.
- A connection can see the Windows sign-in screen and type on it, and nothing else.
- It ends when anyone signs in to Windows, on the PC or remotely.
- The typed password goes only through the direct channel and is never stored or logged.

## Shape

```text
phone  --HTTPS-->  API  --WebSocket opened by the PC-->  network component (LocalService)
phone  ==direct channel (screen and typing)==========>  network component
network component  --local pipe-->  sign-in helper  <--started by--  UniOverDesktop
```

The API carries only the connection setup, the challenge and the proof. The network component has its own service
identity and its own credential. The helper checks the proof against the keys pinned on the PC.

## Parts and order

Each part is one PR against `develop`. A part that would pass 500 changed lines outside tests, or 300 in `apps/agent`,
is split again along the same boundary.

| # | Part | Needs | Can run beside |
|---|---|---|---|
| 1 | Threat model and abuse cases | - | 2, 3 |
| 2 | Service: recognize the state | - | 1, 3 |
| 3 | Contracts | - | 1, 2 |
| 4 | API: credential and channel | 1, 3 | 6 |
| 5 | API: approval and connection setup | 4 | 6, 7 |
| 6 | Service: proof and helper | 1, 2, 3 | 4, 5 |
| 7 | Service: network component | 4, 6 | 5, 9 |
| 8 | Service: installer | 7 | 9 |
| 9 | Web | 3, 5 | 7, 8 |
| 10 | Tests across the parts | 5, 7, 8, 9 | - |
| - | **Gate: checks on a real PC** | 10 | - |

**Gate.** By the decision of 2026-12-31, all the parts are built before the check on a real PC. The mode is offered to
anybody else only after that check: the helper on a real lock screen (ADR 0036), the passkey approval route end to end
(ADR 0041) and test 13. Until then it stays off by default, and no part turns it on.

### 1. Threat model and abuse cases

- **Files:** `docs/security/prelogon-access.md` (new).
- **Delivers:** what is protected, who may do what, the trust boundaries in the diagram above, and one row per abuse
  case with the required answer and the part that enforces it. It starts from the table at the end of this plan.
- **Proof:** every one of the 13 required tests in the ADR appears in a row, and every row names a part and a test.

### 2. Service: recognize the state

- **Files, in `apps/agent/`:** `src/uniover_agent/core/pc/prelogon.py` (new),
  `src/uniover_agent/adapters/secure_desktop_windows.py`, `src/uniover_agent/composition/secure_desktop.py`,
  `tests/test_prelogon_rules.py` (new), `tests/test_secure_desktop_win32.py`, `README.md`.
- **Delivers:** the rule that decides whether the mode may open, and a log line when the answer changes. It starts no
  helper, creates no pipe and opens no network.
- **Proof:** `test_prelogon_rules.py`: the mode is open only when it is turned on, `unlock.json` is valid and it is
  certain that nobody is signed in. A disconnected session counts as signed in; a failed reading keeps the mode closed.

### 3. Contracts

- **Files:** `contracts/agent/messages/prelogon.*.v1.schema.json` (new), `contracts/agent/examples/**/prelogon*`,
  `contracts/agent/secure-desktop/vectors/prelogon-proof.v1.json` (new), `contracts/agent/asyncapi.yaml`,
  `contracts/README.md`, and the files written by `npm run generate`.
- **Delivers:** closed schemas for state, connection offer and answer, challenge, proof and result; and a fixed vector
  for a proof with its own domain, separate from the lock screen one. No message has a field for typed text.
- **Proof:** `npm run validate` accepts every valid example and refuses every invalid one, including extra fields.
  Generating again leaves no difference.

### 4. API: credential and channel

- **Files, in `apps/api/`:** `src/Modules/Devices/UniOver.Modules.Devices/Features/PrelogonAccess/` (new), and in the
  same module `Domain/`, `Features/Agents/`, `Features/Tokens/`, `Persistence/`, `Audit/`, `DevicesModule.cs` and
  `DevicesModuleOptions.cs`; `src/UniOver.Host/appsettings.json`;
  `tests/UniOver.IntegrationTests/Devices/PrelogonAccess/` (new) and `.github/scripts/api-partitions.json`.
- **Delivers:** `Modules:Devices:PrelogonAccess:Enabled`, false by default; a credential only for the network component,
  stored as a hash; and its channel. Revoking the PC invalidates the credential and closes the channel.
- **Proof:** `PrelogonChannelTests`: with the option off the routes answer as unknown; agent and presence tokens are
  refused here, and this credential is refused on their routes; revoking closes an open channel.

### 5. API: approval and connection setup

- **Files:** `Features/PrelogonAccess/` and its tests from part 4;
  `apps/api/src/UniOver.BuildingBlocks.Web/Authentication/StepUp/StepUp.cs`,
  `apps/api/src/Modules/Identity/UniOver.Modules.Identity/Domain/StepUpActions.cs`,
  `apps/api/tests/UniOver.Modules.Identity.Tests/Passkeys/StepUpRulesTests.cs`; `contracts/http/openapi.json` and the
  generated HTTP types.
- **Delivers:** a passkey action of its own, used once; the signed proof with a window of at most 120 seconds; the relay
  of the connection setup; limits per account and per PC; one audit line for each approval or refusal.
- **Proof:** `PrelogonApprovalTests`: only the account that paired the PC gets a proof, an administrator who did not pair
  it gets none, and a confirmation works once. A unit test reproduces the vector of part 3 byte for byte.

### 6. Service: proof and helper

- **Files, in `apps/agent/`:** `src/uniover_agent/core/pc/prelogon.py`, `core/pc/unlock_gate.py`,
  `core/pc/secure_desktop.py`, `adapters/secure_desktop_windows.py`, `composition/secure_desktop.py`;
  `tests/test_prelogon_proof.py` and `tests/test_prelogon_helper.py` (new).
- **Delivers:** the helper on the sign-in screen, without privileges and only while nobody is signed in; the check of
  the new proof; and a pipe that only the network component's service identity can use. The lock screen keeps its
  current behavior.
- **Proof:** `test_prelogon_proof.py` accepts the vector and refuses proofs for another PC, expired, repeated or made for
  the lock screen. `test_prelogon_helper.py`: only state, proof, screen and input are answered, only on the `Winlogon`
  desktop, and a sign-in closes everything, including requests already queued.

### 7. Service: network component

- **Files, in `apps/agent/`:** `src/uniover_agent/core/prelogon_service.py`, `adapters/prelogon_channel.py`,
  `adapters/prelogon_direct.py`, `composition/prelogon.py`, `tests/test_prelogon_service.py`,
  `tests/test_prelogon_direct.py` (all new); `src/uniover_agent/main.py`.
- **Delivers:** a `LocalService` process that opens the channel to the API, receives the phone on the direct channel and
  passes screen and typing to the helper. It does not import files, commands, TV, clipboard or sound. Without a helper
  to talk to, it accepts no phone.
- **Proof:** `test_prelogon_service.py`: no screen or input passes before the helper accepts the proof, a sign-in or a
  revocation closes the connection, and marked text typed in the test appears in no log, error or API message.

### 8. Service: installer

- **Files, in `apps/agent/`:** `tools/install-prelogon.ps1` (new), `tools/install-desktop.ps1`,
  `tools/install-windows.ps1`, `tools/uninstall-windows.ps1`, `tools/unlock-trust.ps1`,
  `tools/windows-permissions.json`, `src/uniover_agent/adapters/elevated_inputs.py`,
  `src/uniover_agent/composition/secure_desktop.py`, `tests/test_install_prelogon_script.py` (new),
  `tests/test_windows_permissions.py`, `README.md`.
- **Delivers:** the component, its credential and its Firewall rule inside the single administrator request, turned
  off; turning it on through the code window of ADR 0042; and complete removal. Turning off the lock turns it off too.
- **Proof:** `test_install_prelogon_script.py`: a new install leaves the mode off, a declined request changes nothing, a
  failed step restores the previous state, and removal leaves no service, rule, credential or file.

### 9. Web

- **Files, in `apps/web/`:** `src/app/modules/devices/prelogon-access*` (new), `devices-api.ts`, `own-pcs*`;
  `src/app/modules/pc/pages/prelogon.page*` (new), `src/app/modules/pc/pc.routes.ts`;
  `src/app/core/auth/step-up/`, `src/app/modules/settings/audit-labels*`, `e2e/pc/prelogon.spec.ts` (new).
- **Delivers:** the option appears only when the PC reports the mode ready. The person confirms with the passkey, sees
  the sign-in screen and types. The page says what the connection reaches, recommends a password on every Windows
  account, and says when the connection ended because someone signed in. Typed text is never kept on the phone.
- **Proof:** `prelogon.page.spec.ts`: nothing connects before the confirmation, only screen and typing are offered,
  and a sign-in ends the page with a clear message. The page answers and speaks what
  `contracts/agent/prelogon/vectors/phone.v1.json` holds, the file the API and the PC are tested with. Checked at 390
  and 320 px, light and dark, with reduced motion and screen reader names.

### 10. Tests across the parts

- **Files:** `apps/agent/tests/test_prelogon_end_to_end.py`, `contracts/agent/prelogon/vectors/phone.v1.json`,
  `apps/agent/tools/test-prelogon.ps1` (still to come), `apps/agent/README.md`, `docs/security/prelogon-access.md`.
- **Delivers:** the abuse cases run through the real network component and helper code together, with stand-ins only for
  Windows and the API; and a script for the check on a real PC. Each earlier part still ships its own tests. The
  end-to-end test covers required tests 1, 3, 5, 9 and 10 of the ADR.
- **Proof:** the end-to-end test passes, and on a real PC, after a restart and after a power cut: sign in from the phone,
  see the mode end and see the agent take over. The feature is not offered in a release before this passes.

## Abuse cases and where they are proven

The number is the required test in ADR 0046.

| ADR | Case | Required answer | Part |
|---|---|---|---|
| 1 | Screen or input asked for without a valid proof | Refused; only the state answers | 6, 7 |
| 2 | Proof for another PC, expired, repeated or for the lock screen | Refused | 3, 6 |
| 3 | `unlock.json` missing, unreadable or writable by another account | The mode does not open | 2, 6 |
| 4 | Account that did not pair the PC, including an administrator | No proof is issued | 5 |
| 5 | Request after someone signs in, even if already queued | Connection closed, request not served | 6, 7 |
| 6 | Disconnected session, or a failed session reading | Treated as signed in; the mode stays closed | 2 |
| 7 | Any other operation, or any other desktop | Refused | 3, 6 |
| 8 | Another process talks to the helper | Refused before reading its request | 6 |
| 9 | Typed text in logs, audit, errors or API messages | Never present | 3, 5, 7 |
| 10 | PC revoked during a connection | Connection closed, credential invalid | 4, 7 |
| 11 | Repeated attempts | Limited per account and per PC, each decision audited | 5 |
| 12 | Administrator request declined, new install, removal | No change; mode off; nothing left behind | 8 |
| 13 | Restart and power cut on a real PC | Sign-in works, the mode ends, the agent takes over | 10 |

## Turning it off

Each switch is enough by itself: the API option, the lock on the PC, revoking the PC in the app, or removing the
component. Presence keeps working after any of them except revoking, which ends it too.
