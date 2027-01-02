# 0065. How a TV permission is lost, and a sealed copy for a new phone

- **Status:** Proposed (the table describes the code of 02/01/2027; the sealed copy is only a design, nothing of it is built)
- **Date:** 02/01/2027

Completes [ADR 0062](0062-tv-permission-from-the-phone.md), which says how the PC uses the permission given to the phone.

## Context

A person who allowed a TV once should not have to walk to it again. "Lost" here means that the person has to accept on the TV again, or type its code again. A permission that is still stored but that nothing uses any more counts as lost.

What each family gives:

| Family | What the TV gives | Where it stays |
|---|---|---|
| Samsung | A token, tied to the client name | Phone: encrypted list of TVs. PC: Windows Credential Manager |
| Android TV | It remembers the certificate of whoever typed the code | Phone: a key of the Android Keystore, which cannot be read. PC: `cert.pem` and its key, in the data folder |
| Android TV, debugging port | It remembers the key of the phone | Phone: another key of the Android Keystore |
| Roku | Nothing: it asks no permission | Only its address and serial number are kept |

## Every way it is lost

"Kept" means that the person does nothing. Paths are short: `tv/` is `apps/mobile/android/app/src/main/java/br/uniover/app/tv/`, `agent/` is `apps/agent/src/uniover_agent/`, `web/` is `apps/web/src/app/`. Line numbers are of the date above.

### On the phone

| What happens | Family | Result today | Where | Test |
|---|---|---|---|---|
| One refusal, by mistake or while the TV starts | Samsung | Kept: rests 30 minutes and the token is tried once more | `tv/samsung/PairAgain.java:86` | `SamsungPairAgainTest.oneRefusalIsTriedOnceMoreAfterTheRest` |
| Two refusals in separate sessions | Samsung | **Lost**, on purpose: somebody said no twice | `tv/samsung/PairAgain.java:86` | `SamsungPairAgainTest.twoRefusalsStayUntilAPairingFromThePhone` |
| The TV does not answer, or gives up its question | Samsung | Kept: rests, then the token is tried again | `tv/samsung/PairAgain.java:99` | `SamsungPairAgainTest.threeSilencesRestAndThenTheTokenIsTriedAgain` |
| Refusals while the TV starts | Android TV | Kept: it takes 3, at least 30 seconds apart | `tv/androidtv/TvMemory.java:27` | `AndroidTvFamilyTest.aTvThatRefusesWhileItStartsIsStillPaired` |
| Three refusals | Android TV | **Lost**: the TV no longer knows the phone | `tv/androidtv/TvMemory.java:27` | `AndroidTvFamilyTest.aPhoneThatIsNotPairedIsToldSoWhenTheTvInsists` |
| The TV got another address | All | Kept: it is looked for, and only the one that proves who it is counts | `tv/core/TvSearchAgain.java:46` | `SamsungMovedTest`, `AndroidTvMovedTest`, `RokuMovedTest` |
| The Keystore fails for a moment | All | Kept: nothing is replaced, and the next call reads again | `tv/core/SealedFile.java:29`, `tv/androidtv/KeystoreIdentity.java:35` | `PairedTvsTest.aTemporaryKeystoreFailureNeverReplacesTheList`, `KeystoreIdentityTest.aTemporaryKeystoreFailureNeverMakesAnotherKey` |
| The list of TVs is damaged, or its key is gone | All | **Lost**: the file is set aside and the list starts empty | `tv/core/SealedFile.java:29` | `PairedTvsTest.startsEmptyWhenTheFileCannotBeOpened` |
| One account leaves a TV that another account of the phone also has | All | Kept for the other account | `web/modules/tv/data/transport/phone-tvs.ts` (`drop`) | `phone-tvs.spec.ts`, "with a TV that another account of this phone also paired" (pull request 3990) |
| The last account leaves the TV | All | **Lost**, on purpose | the same | the same, "forgets it when the last account leaves it" |
| Two records of one TV are joined | All | Kept: the link moves in one write | `web/modules/tv/data/transport/phone-tvs.ts` (`followJoined`) | `phone-tvs.spec.ts`, "moves the link in one write, and the app forgets nothing" |
| Sign out with "erase data", then pair again | Samsung | Kept: only the links of that account leave, and the token is found by the id of the TV | `web/core/session/device-data.ts:179`, `tv/samsung/SamsungFamily.java:258` | `SamsungPairAgainTest.aTvThatStillKnowsThePhoneAsksNothing` |
| The same | Android TV | **Lost**: pairing always asks the code | `tv/androidtv/AndroidTvFamily.java` | None |
| The app is removed and installed again, or its data is cleared | Samsung, Android TV | **Lost**: the file and the keys go with the app | `AndroidManifest.xml:5` (`allowBackup="false"`) | None |
| A new phone | Samsung, Android TV | **Lost**: neither a backup nor a transfer takes anything | `res/xml/data_extraction_rules.xml` | None |
| The app comes signed with another key | Samsung, Android TV | **Lost**: Android refuses the update, so the app has to be removed first | `apps/mobile/android/app/build.gradle:74` | None |

### On the PC

| What happens | Family | Result today | Where | Test |
|---|---|---|---|---|
| One refusal | Samsung | Kept: rests 30 minutes, then a command of a person tries once | `agent/adapters/tv_samsung.py:325` | `test_tv_samsung_refusals.py::test_one_refusal_is_tried_again_by_the_next_key_after_the_rest` |
| Two refusals in separate sessions | Samsung | **Lost**, on purpose | the same | `test_tv_samsung_refusals.py::test_two_refusals_in_separate_sessions_are_final` |
| No answer, a network error or standby | Samsung | Kept: it never counts as a refusal | `agent/adapters/tv_samsung.py:311` | `test_tv_samsung_refusals.py::test_what_is_not_a_refusal_never_ends_the_tries` |
| Three spaced refusals of the certificate | Android TV | **Lost**: fewer, or close together, do not count | `agent/core/tv/session.py:1515` | `test_tv_session_pairing.py::test_refused_certificate_only_means_not_paired_after_three_spaced_refusals` |
| The Credential Manager fails halfway | Samsung | Kept: one whole pair stays, and it comes back from the copy by TV | `agent/composition/samsung_tokens.py:80` | `test_tv_samsung_vault.py` |
| The PC is pointed to another TV and back | Samsung | Kept: each TV has its own entry | `agent/composition/samsung_tokens.py:189` | `test_tv_samsung_owner.py::test_pairing_another_tv_under_the_old_identity_keeps_both_tokens` |
| The same, with a token saved before tokens recorded their TV | Samsung | **May be lost**: when the other TV has a kept token, that one takes the place of a token whose TV is unknown | `agent/composition/samsung_tokens.py:189` | None |
| UniOver is uninstalled | Samsung | **Lost**: every credential of the service leaves | `apps/agent/tools/uninstall-windows.ps1:657` | `test_uninstall_windows.py::test_without_force_it_removes_the_registrations_and_keeps_the_data` |
| The same | Android TV | Kept with the data folder; **lost** with `-ForceRemoveFolder` | `apps/agent/tools/uninstall-windows.ps1:735` | the same test; `test_uninstall_windows_folders.py` |
| The person who gave the phone's permission stops owning the TV or having the PC | Samsung | **Lost**, on purpose: ADR 0062, "Revocation" | `agent/composition/samsung_tokens.py:435` | `test_tv_samsung_phone_forget.py`, `TvPhoneAccessLossTests.cs` |

### On the TV

| What happens | Family | Result today | Test |
|---|---|---|---|
| The device is removed from the list of the TV, or the TV goes back to factory settings | Samsung, Android TV | **Lost**: only the TV decides this | `SamsungFamilyTest.aTvThatForgotThePhoneIsAskedAgainOnlyByAPairing` |
| The TV shows another certificate | Samsung | **Lost** until the person pairs again: the token does not go to a certificate it was not given by | `SamsungPairAgainTest.theSameTvWithANewCertificateIsPairedAgain`, `test_tv_samsung_pin.py::test_another_certificate_gets_no_byte_and_asks_for_permission` |

## What the table says

1. A passing failure no longer loses a permission, on the phone or on the PC, with one exception: a token of unknown TV on the PC.
2. The losses on purpose stay. Trying forever after a real "no" would put the question on the screen of somebody who already answered.
3. Most of what is left comes from a storage that is gone: a new phone, a removed app, a damaged list or an uninstalled PC. The phone has no answer to these today. A PC can receive the permission of a Samsung from the phone again (ADR 0062).

## Design: a sealed copy for a new phone

Not built. It is off until the owner of the product decides, because it puts a secret, sealed, on the server for the first time.

### What the copy can hold

| Family | In the copy | On the new phone |
|---|---|---|
| Samsung | Token, client name, certificate and id of the TV | Works with nothing on the TV, **if** the TV does not tie the token to the network card (not proven, as in ADR 0062) |
| Android TV | Name, id and certificate of the TV, without the key | The TV is already in the list and only its code is asked |
| Android TV, debugging port | Nothing | It asks again |
| Roku | Name and serial number | Works |

The keys of Android TV are made in the Android Keystore and cannot be read. Making them outside it, so that they could be copied, would weaken every phone to spare one code on a new one, so they stay where they are.

### How it works

1. **The person turns it on**, in the app. The app makes a random code of 128 bits and shows it once, in a native window, as groups of letters and digits with check digits. The person keeps it. A password chosen by the person is not accepted: the server could guess it without limit.
2. **The app seals.** The key comes from the code by HKDF-SHA256, with its own purpose line, `uniover-tv-copy-v1`, and a random salt for each copy. The text is sealed with AES-256-GCM. The account, the version of the format and the id of the copy are authenticated data, so a copy does not open as one of another account or format.
3. **The phone keeps the derivation input in its vault**, so each accepted TV or renewed token makes a new copy without asking the code again. Each copy replaces the former one as a whole.
4. **The server stores text that it cannot open**: one copy for each account and phone, with its date and size limit. It never receives the code, nor a hash of it.
5. **On the new phone** the person signs in, picks the copy by the name of the phone and its date, and types the code in a native window. The page never sees the code or what was opened.
6. **Nothing is sent to a TV on opening the copy.** The entries go to the vault of the new phone. The first command of the person for each TV compares the certificate on that very connection before the token leaves, as in ADR 0062. A refusal counts as any other.

### Rules

- Only TVs that the account owns. One received from a family or as a guest never enters the copy, because its access ends when the sharing ends.
- Each account of the phone has its own copy and code, with only the TVs of that account.
- Turning it off, signing out with "erase data" and deleting the account delete the copy on the server.
- A lost code cannot be recovered. The person makes another copy from the old phone, or accepts on each TV again, as today.
- The logs have the id of the copy, its size and the outcome. Never the code, the text or the names of the TVs.

### Threats

| Threat | Result |
|---|---|
| The server, or its database, is taken | It has text sealed with a key of 128 random bits |
| The server returns an older copy | The TV may refuse an old token, and the person accepts again. Nothing else is gained |
| Somebody enters the account | Without the code the copy does not open |
| Somebody has the account and the code | They get the tokens, which only work inside the network of the TV. Removing `UniOver Phone` on the TV ends it |
| The old phone was sold or stolen | The copy changes nothing there: removing it on the TV also ends the new phone, which then asks again |

### To prove before building

1. That a real Samsung TV accepts the token from another phone. If it does not, the copy saves only the list of TVs and is not worth building.
2. That a person finds the code when the phone is changed. The moment to offer the copy is a question of product, not of this record.

## Consequences

- A change that adds a way of losing a permission, or closes one, updates the table.
- The rows with no test are the ones to cover first when their code changes.
- The rest and the number of refusals are parameters: `SamsungOptions` on the phone, `tv_permission_rest_seconds` and `tv_permission_refusals_needed` on the PC.

## Alternatives considered

- **The backup of Android:** it would take the encrypted list without its key, which cannot leave the phone. It is also off for the whole app, sign-in included.
- **Straight from the old phone to the new one, by a QR code:** no copy on a server, but it does not help who lost or broke the phone. It can be added later with the same sealed format.
- **The PC as the keeper of the copy:** it already has the permission of the TVs it drives, but not everybody has a PC, and giving it back to a phone would be a new way for the token to leave the PC.
- **A key that the server keeps:** nothing for the person to keep, but the server could read every token.
