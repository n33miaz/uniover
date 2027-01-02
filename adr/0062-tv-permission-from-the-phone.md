# 0062. The PC uses the TV permission given to the phone

- **Status:** Proposed
- **Date:** 31/12/2026

Replaces decision 1 of [ADR 0061](0061-tv-do-celular-tambem-por-um-pc.md). The other decisions there still hold.

## Context

A Samsung TV ties its "Allow" to the client name and to a token. The phone connects as `UniOver Phone` and the PC as `UniOver`, so the TV sees two remotes and asks twice. The owner does not want a second question for a TV that somebody of the account already allowed.

The token is a secret: whoever has it, inside the network of the TV, controls the TV. It has to reach the PC through the API, which must not be able to read it.

## Decision

1. **The phone gives its permission to the PC, sealed.** The PC creates a P-256 pair in memory for one delivery, valid for 5 minutes and one use (see "The life of a delivery"). The app seals the client name, the token, the id that the TV reports and the SHA-256 of the TV's certificate. The seal is the one of [ADR 0059](0059-aspirador-pelo-agente.md) (ECDH, HKDF-SHA256, AES-256-GCM) with its own first line, `uniover-tv-access-v1`, so a text sealed for one purpose does not open for the other. The PC, the TV, the delivery and the public key are authenticated data.
2. **The person types on the phone a code that the PC shows.** A sealed text alone does not stop a server that swaps the public key for its own. The code is the first 80 bits of the SHA-256 of the same data, as in ADR 0059, typed in a native window of the app. What the person types stays on the phone (see "What the code proves"). It is asked once for each TV and PC, never for each use, and it is on the PC, not on the TV.
3. **A permission that the PC already has comes first.** With a working one, the PC answers `already_allowed` before showing any code. Its own permission is never overwritten: the one from the phone is kept beside it, under the identity of the TV.
4. **The PC checks which TV it is before the token leaves.** First, it must be driving the TV of the request, and that TV must report the id that came sealed. Then it opens the connection that will carry the token and compares the certificate shown **on that very connection** with the one that came sealed, before it writes the token. A certificate seen on an earlier connection proves nothing about this one. If a check fails, or the connection is replaced, the token is not written.
5. **One connection proves it.** The PC uses that connection once, with the client name and the token of the phone, and closes it if the TV does not accept at once. If it accepts, the permission is kept and used. `tv_unreachable` and `tv_standby` are only for what was known before the token was written. After that, without a clear answer, the outcome is `failed`: the token may have reached the TV, and nothing tries again by itself.
6. **A TV that refuses changes nothing else.** The permission stays in the vault, marked as refused, and the answer is `phone_permission_refused`. The PC does not try it again by itself and never asks for a new acceptance by itself. The person may give it again, or ask the TV as today.

## The life of a delivery

- **One open delivery for each PC.** It belongs to the connection with the API on which its `begin` arrived.
- **5 minutes**, counted by the PC on its monotonic clock from the creation of the pair. No time from a message counts.
- **One claim.** The `put` with the `transferId` of the open delivery takes it in one atomic step, before opening the sealed text and before any contact with the TV. From then on the delivery is over and the private key is used only by that `put`, even if it fails. Another attempt needs another `begin`, with another code.
- **A second `put`** for the same delivery, at the same time or later, gets `expired` and never reaches the TV. So does a `put` with an unknown `transferId`, which leaves the open delivery as it was.
- **A second `begin`**, for any TV, gets `busy` while a delivery is open or a `put` is running. The open delivery and its code stay. Replacing it would let the server change the code that the person is reading.
- **At most 10 deliveries begin in an hour** (default of the agent, a setting); beyond that, `busy`. "What the code proves" says why.
- **A lost connection with the API**, or its replacement by another, ends the open delivery and closes the window with the code. A `put` that already claimed it runs to its end and is not repeated. Keeping the delivery would leave an API that forgot it with `busy` for up to 5 minutes.
- **A lost answer never causes a second attempt on the TV.** The API reports "maybe" and neither side repeats the `put`. The next `begin` tells the truth: `already_allowed` if the permission was kept and works.

## What the code proves

The server forwards the PC, the TV, the delivery and the public key, so it can compute the code that the PC shows. The code is not a secret from it, and knowing it does not help:

1. To read the token, the server must give the app a public key of its own. The app seals for the key that it received.
2. The app computes the code from that offer, with the other values of the request, and compares it with what the person typed from the screen of the PC. It seals only if they are equal, and for the same key that it used in the computation. So the key of the server must give the **same 80 bits** as the key of the PC.
3. The server does not choose the key of the PC, which is random and created after the `begin`. It cannot prepare two keys that agree; it has to hit one given value. Each key that it tries has a chance of 1 in 2^80, and about 1.2 × 10^24 tries are expected.
4. To expect that inside the 5 minutes it would have to try about 4 × 10^21 keys per second. With 10^12 per second, the chance in one delivery is about 1 in 4 billion.
5. The 5 minutes do not limit the work done before. The server creates the `transferId` and knows the PC and the TV, so it can compute codes of its own keys in advance and look for the one of the PC when the offer comes. The chance is then the number of keys prepared divided by 2^80, **for each delivery that begins**: a year at 10^12 per second gives about 1 in 38,000, if it can also store or search all of them.
6. A `drop` or a cut connection ends a delivery, so the server could begin one after another until a code is in its list, and leave only that one on the screen. This is why the PC limits how many begin in an hour: 10 keep that chance near 1 in 3,800 in the hour, after the year of work of item 5. The protection is the 80 bits, this limit and the person who types, not the 5 minutes.

For this reason the app must compute the code itself. A code, or an "equal", that came from the server would come from who the code protects against.

## The way without the code

The app has a second way, in which the person types nothing. It is **off**, and only the owner of the product may turn it on.

- **What the code stops.** A taken API swaps the public key of the PC in the offer for its own, opens the sealed text and reads the token of the TV. Without the code nothing in the app notices the swap, and "What the code proves" no longer holds.
- **Where it is.** `TV_PERMISSION_WITHOUT_CODE` is a constant of the build of the Android app. It is not an option of the page, a setting of the account or an answer of the API: the page comes from the server that the code protects against, so an option there would end the protection even while off. Turning it on takes a change of the code and a new version of the app.
- **Only for a PC of the same account.** The page says it in `sameAccount`, and a PC shared by another account still needs the code. The app cannot check what the page says: this keeps the rule while the server is honest, and is no defense against a taken one.
- **What stays.** The app has to be open, on the same page, and the TV has to be paired. The text is still sealed to the key of the offer, and a delivery refused by its wrong codes stays refused.

## Who may send

| Rule | Who enforces it |
|---|---|
| Only the owner of the TV, never somebody who received it shared or a guest | API |
| Only to a PC of the same account or shared with it; any other answers as one that does not exist | API |
| Only with the app open, after the person typed the code | App |
| Only to the PC whose screen the person can read | The code |
| Only for the TV that the PC drives now | Agent |

## Threat model

| Threat | Result |
|---|---|
| The server, or its database, is taken | It forwards text that it cannot open. A swapped public key gives another code, unless the server finds one that matches 80 bits, and the app seals nothing. It can still send commands to the TV through the PC, as today |
| A delivery is recorded and replayed | It does not open: the pair of the PC is gone after one use or 5 minutes |
| A delivery is redirected to another PC, TV or request | It does not open: they are authenticated data |
| Another device answers at the address of the TV, even between two connections | It shows another certificate on the connection that would carry the token, and gets no token |
| The PC is taken | The token leaves with it, as the PC's own token would. Revoke it on the TV |
| The person is convinced to type a code from elsewhere | Remains. The native window says that the code is on the screen of the PC |

## Revocation

- **From the app:** `tv.access.drop.v2` names one delivery. The PC cancels it if it is open, deletes the stored permission if that delivery installed it, and only then answers `ok`. For any other delivery it answers `ok` and changes nothing. The API stops offering that path at once and repeats the message after each `hello` until the PC confirms it. A PC that never connects again keeps the token.
- **A `drop` cannot delete the permission of another delivery.** Two accounts can have a record of the same TV and reach the same PC, and a row of the API exists before anything is proven. So the PC stores the id of the delivery with the permission, in the same write, and compares it. Each row of the API keeps the id of its delivery and sends the `drop` of that one only. This also makes a repeated `drop` harmless. The API stores the pending `drop`, so that a restart does not forget it, and sends no new `begin` of that TV record to that PC until it is confirmed; the record of another person is not held back. The PC takes the `tv.access.*` messages in the order of arrival. During a `put`, a `begin` and another `put` are refused at once, and a `drop` waits.
- **Who proves the TV has it.** A `put` that the TV accepted replaces the permission that the PC had for that TV, whoever gave it, and a later `drop` of the former one changes nothing. One that the TV refused does not replace a permission that works.
- **`tv.access.v1` is never listed.** The agent of 0.92.0 declares it as soon as the API lists it, and its `tv.access.drop.v1` carries only the TV, so it deletes the permission whoever gave it. The meaning of a published message does not change, so the new behavior has its own capability, `tv.access.v2`, and its own message. The API offers nothing to an agent with only the former one. A permission stored without the id of a delivery, which no production PC has, is not deleted by any `drop`.
- **When the sharing ends.** A permission depends on the person who gave it still owning the TV and still having the PC. When that person is no longer the owner of the TV, even if they still see it as somebody it is shared with, or when the PC is no longer theirs nor shared with them, the API at once stops using that path, forwards no `put` for it and queues the `drop` of what that person gave, as above. A person who only received the TV loses their own access and nothing else changes: the permission is not theirs, and the PC keeps it for the others.
- **On the TV:** removing `UniOver Phone` from its list of devices revokes the phone and every PC that received its permission. This is the only way that does not depend on the PC.
- Removing the PC from the account does not delete what is in its vault, so the screen must say to revoke it on the TV.

## What is logged

The type of the message, the ids of the PC, of the TV and of the delivery, and the outcome code, from a closed list. Never the token, the sealed text, the typed or shown code, the id that the TV reports or the certificate. The messages are closed and have no field for them.

## Consequences

- A TV allowed on the phone needs no new acceptance on its screen for the PC.
- The TV sees one remote where there were two: it cannot tell the phone from the PC.
- **Not proven:** whether a real TV accepts from a PC the permission given to a phone. Some models may tie it to the network card. Such a TV may show its question for a moment during the one connection of decision 5.
- A PC with no screen, or with the session locked, cannot receive the permission.
- An agent without `tv.access.v2`, or an older app, keeps the behavior of today.

## Alternatives considered

- **Seal without a code:** one step less, but the server could read the token by swapping the key. It is built and off: see "The way without the code".
- **A fixed pair for the PC:** the code would be typed once for each PC, but a removed delivery could be replayed, and who takes the PC would open recorded ones.
- **The PC with the phone's name and no token:** the TV would ask again.
- **Put the permission in the PC's own slot:** a refusal would lose the permission that the PC had.
