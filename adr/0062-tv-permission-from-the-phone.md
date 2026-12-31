# 0062. The PC uses the TV permission given to the phone

- **Status:** Proposed
- **Date:** 31/12/2026

Replaces decision 1 of [ADR 0061](0061-tv-do-celular-tambem-por-um-pc.md). The other decisions there still hold.

## Context

A Samsung TV ties its "Allow" to the client name and to a token. The phone connects as `UniOver Phone` and the PC as `UniOver`, so the TV sees two remotes and asks twice. The owner does not want a second question for a TV that somebody of the account already allowed.

The token is a secret: whoever has it, inside the network of the TV, controls the TV. It has to reach the PC through the API, which must not be able to read it.

## Decision

1. **The phone gives its permission to the PC, sealed.** The PC creates a P-256 pair in memory for one delivery, valid for 5 minutes and one use. The app seals the client name, the token, the id that the TV reports and the SHA-256 of the TV's certificate. The seal is the one of [ADR 0059](0059-aspirador-pelo-agente.md) (ECDH, HKDF-SHA256, AES-256-GCM) with its own first line, `uniover-tv-access-v1`, so a text sealed for one purpose does not open for the other. The PC, the TV, the delivery and the public key are authenticated data.
2. **The person types on the phone a code that the PC shows.** A sealed text alone does not stop a server that swaps the public key for its own. The code is the first 80 bits of the SHA-256 of the same data, as in ADR 0059, typed in a native window of the app. It is asked once for each TV and PC, never for each use, and it is on the PC, not on the TV.
3. **A permission that the PC already has comes first.** With a working one, the PC answers `already_allowed` before showing any code. Its own permission is never overwritten: the one from the phone is kept beside it, under the identity of the TV.
4. **The PC checks which TV it is before the token leaves.** It must be driving the TV of the request, that TV must report the id that came sealed, and the connection must show the certificate that came sealed. Otherwise nothing is sent to the TV.
5. **One connection proves it.** The PC opens the TV once, with the client name and the token of the phone, and closes the connection if the TV does not accept at once. If it accepts, the permission is kept and used.
6. **A TV that refuses changes nothing else.** The permission stays in the vault, marked as refused, and the answer is `phone_permission_refused`. The PC does not try it again by itself and never asks for a new acceptance by itself. The person may give it again, or ask the TV as today.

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
| The server, or its database, is taken | It forwards text that it cannot open. A swapped public key gives another code, and the app seals nothing. It can still send commands to the TV through the PC, as today |
| A delivery is recorded and replayed | It does not open: the pair of the PC is gone after one use or 5 minutes |
| A delivery is redirected to another PC, TV or request | It does not open: they are authenticated data |
| Another device answers at the address of the TV | It shows another certificate and gets no token |
| The PC is taken | The token leaves with it, as the PC's own token would. Revoke it on the TV |
| The person is convinced to type a code from elsewhere | Remains. The native window says that the code is on the screen of the PC |

## Revocation

- **From the app:** `tv.access.drop.v1` deletes the permission from the PC. The API stops offering that path at once and repeats the message after each `hello` until the PC confirms it. A PC that never connects again keeps the token.
- **On the TV:** removing `UniOver Phone` from its list of devices revokes the phone and every PC that received its permission. This is the only way that does not depend on the PC.
- Removing the PC from the account does not delete what is in its vault, so the screen must say to revoke it on the TV.

## What is logged

The type of the message, the ids of the PC, of the TV and of the delivery, and the outcome code. Never the token, the sealed text, the typed or shown code, the id that the TV reports or the certificate. The messages are closed and have no field for them.

## Consequences

- A TV allowed on the phone needs no new acceptance on its screen for the PC.
- The TV sees one remote where there were two: it cannot tell the phone from the PC.
- **Not proven:** whether a real TV accepts from a PC the permission given to a phone. Some models may tie it to the network card. Such a TV may show its question for a moment during the one connection of decision 5.
- A PC with no screen, or with the session locked, cannot receive the permission.
- An agent without `tv.access.v1`, or an older app, keeps the behavior of today.

## Alternatives considered

- **Seal without a code:** one step less, but the server could read the token by swapping the key.
- **A fixed pair for the PC:** the code would be typed once for each PC, but a removed delivery could be replayed, and who takes the PC would open recorded ones.
- **The PC with the phone's name and no token:** the TV would ask again.
- **Put the permission in the PC's own slot:** a refusal would lose the permission that the PC had.
