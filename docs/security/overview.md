# Security overview: what is verified

Every statement below is backed by a file and line in this repository, or marked **not verified** when the
repository cannot show it. The public landing page only claims what appears as verified here.
Line numbers refer to the commit this document was written on.

## 1. Tokens and sessions

| Item                  | Fact                                                                                                                                                                                                         | Evidence                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Access token          | JWT signed with **HS256** (HMAC-SHA-256, symmetric). No RSA or elliptic curve in the token.                                                                                                                  | `apps/api/src/UniOver.BuildingBlocks.Web/Authentication/JwtKeySet.cs:27`                                                                      |
| Signing key size      | At least 32 bytes (256 bits), base64, supplied only through the environment; a missing or short key makes the issuer refuse to run outside Development/Testing.                                              | `JwtKeySet.cs:10`, `:23`, `:36-40`, `:94`                                                                                                     |
| Key rotation          | A previous key can validate (never sign) while a new one signs; each key has a `kid` derived from a hash of its content. Rotation is operational, not automatic.                                             | `JwtKeySet.cs:13-14`, `:67-80`, `:102-103`                                                                                                    |
| Access token lifetime | 10 minutes by default (validated range 1 to 60).                                                                                                                                                             | `apps/api/src/Modules/Identity/UniOver.Modules.Identity/IdentityModuleOptions.cs:24`, `:111`; `apps/api/src/UniOver.Host/appsettings.json:30` |
| Refresh token         | 32 random bytes; only its SHA-256 is stored; rotated on every use; reusing a rotated token is treated as theft and revokes the session family (one exception: proven recovery by the same device, ADR 0015). | `apps/api/src/Modules/Identity/UniOver.Modules.Identity/Security/SecretTokens.cs:6-17`; `adr/0011-autenticacao.md:16-18`                      |
| Refresh lifetime      | 60 days without use, 365 days absolute cap.                                                                                                                                                                  | `apps/api/src/Modules/Identity/UniOver.Modules.Identity/Domain/RefreshToken.cs:62`, `:65`                                                     |
| Refresh cookie        | `HttpOnly`, `Secure`, `SameSite=Strict`; `Secure` can only be disabled in Development/Testing.                                                                                                               | `.../Identity/Security/AuthCookieWriter.cs:15-21`, `:48-50`                                                                                   |
| Device (agent) token  | `uo_dev_` + 32 random bytes; only SHA-256 stored; shown once. SHA-256 is enough because the secret has full entropy.                                                                                         | `apps/api/src/Modules/Devices/UniOver.Modules.Devices/Domain/DeviceSecrets.cs:6-25`, `:50`                                                    |
| PC session ticket     | `base64url(payload).base64url(HMAC-SHA256)`, key derived with HKDF from the signing key; token valid 30 s.                                                                                                   | `.../Devices/Features/PcControl/PcRtcTickets.cs:27`, `:46-48`, `:66`; `PcRtcSessions.cs:52`                                                   |

## 2. Passwords and accounts

| Item               | Fact                                                                                                                                                                                                                                                                             | Evidence                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Password hashing   | PBKDF2 through the ASP.NET Core Identity hasher. The iteration count and PRF are the library defaults, **not set in this repository** (not verified here which numbers the shipped library version uses). The hash is upgraded on login when the library reports old parameters. | `.../Identity/Security/PasswordService.cs:5-8`, `:16-33`, `:45-49`    |
| Unknown e-mail     | Verified against a dummy hash so response time does not reveal whether the account exists.                                                                                                                                                                                       | `PasswordService.cs:23-26`                                            |
| Lockout and length | 5 failures trigger a lockout that grows from 60 s up to 15 min; minimum password length 10.                                                                                                                                                                                      | `apps/api/src/UniOver.Host/appsettings.json:34-38`                    |
| Passkeys           | WebAuthn through the Fido2 library, used to confirm dangerous actions. The credential algorithm is chosen by the user's authenticator, not pinned in this repository.                                                                                                            | `.../Identity/Security/WebAuthn.cs:33`; `adr/0011-autenticacao.md:18` |

## 3. Transport

| Item                                                   | Fact                                                                                                                                                                                                                                                                                                            | Evidence                                                                                                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| HSTS                                                   | `max-age=31536000; includeSubDomains` outside Development.                                                                                                                                                                                                                                                      | `apps/api/src/UniOver.BuildingBlocks.Web/Security/SecurityHeaders.cs:38`, `:49-51`, `:66-68`                                                        |
| Browser policy                                         | CSP without `unsafe-inline`, `frame-ancestors 'none'`, `connect-src 'self'`, `nosniff`, `Referrer-Policy: no-referrer`, camera/microphone/geolocation denied.                                                                                                                                                   | `SecurityHeaders.cs:30-36`, `:61-64`                                                                                                                |
| Agent to server                                        | The agent refuses a non-HTTPS API address unless a development flag is set; the WebSocket uses a verified TLS context (system trust store) and sends the device token as a bearer header.                                                                                                                       | `apps/agent/src/uniover_agent/config.py:448-459`; `apps/agent/src/uniover_agent/adapters/transport_ws.py:197-213`; `adapters/ssl_contexts.py:21-25` |
| Direct PC channel                                      | WebRTC (DTLS-SRTP, provided by `aiortc`). The DTLS fingerprint travels through the authenticated API channel and an offer without a fingerprint is rejected.                                                                                                                                                    | `apps/agent/src/uniover_agent/adapters/pc_direct_aiortc.py:10`, `:149`                                                                              |
| DTLS key exchange                                      | Restricted to **classical** groups `X25519:P-256:P-384`; the hybrid post-quantum group is deliberately disabled because the larger ClientHello did not fit one datagram. This part is **not** post-quantum today.                                                                                               | `pc_direct_aiortc.py:60-79`                                                                                                                         |
| TLS versions, ciphers, key exchange at the public edge | **Not verified.** TLS terminates at the hosting edge, which is configured in the host panel, not in this repository (`render.yaml:1-12` says so). Whether hybrid post-quantum key exchange (X25519MLKEM768) is offered there cannot be checked from the repo; it can be measured from outside with a TLS probe. |                                                                                                                                                     |

## 4. Storage

| Item                                 | Fact                                                                                                                                     | Evidence                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Secrets at rest in the database      | Refresh, pairing and device secrets are stored only as SHA-256 hashes; passwords as PBKDF2 hashes.                                       | sections 1 and 2                                                                                            |
| Agent secrets on the PC              | Device token in the Windows Credential Manager (`keyring`); presence token encrypted with machine-scope DPAPI plus fixed entropy.        | `apps/agent/src/uniover_agent/adapters/secret_store_keyring.py:1`; `adapters/presence_files.py:1-8`, `:177` |
| Database encryption at rest, backups | **Not verified.** The database is a managed service (`SECURITY.md` scope section); its disk encryption is not visible in the repository. |                                                                                                             |
| Agent updates                        | Release manifest signed with **Ed25519** (classical public-key) listing the SHA-256 of the package.                                      | `adr/0018-manifesto-assinado-do-agente.md:15-24`                                                            |

## 5. Post-quantum position

Large quantum computers would break classical public-key schemes (RSA, elliptic curves) through Shor's
algorithm; symmetric ciphers and hashes are only weakened by Grover's algorithm (a 256-bit key keeps about 128 bits of
strength). National plans (NSM-10, CNSA 2.0) target migration of classical public-key crypto by 2035.

Already outside that risk, verified above:

- HMAC-SHA-256 for the access token and the PC ticket (symmetric, 256-bit key).
- SHA-256 for refresh, pairing and device secrets at rest.
- 256-bit random secrets (refresh, device).

Depending on classical public-key crypto (migration needed, not done):

- The TLS handshake at the edge (key exchange and certificate signatures); hybrid support **not verified**.
- The DTLS handshake of the direct PC channel (X25519/P-256/P-384, hybrid disabled on purpose).
- Passkey signatures (authenticator-dependent) and the Ed25519 update manifest.
- Which symmetric cipher and key length TLS and DTLS-SRTP end up using is negotiated, not pinned in this
  repository, so no AES-256 claim is made.

Plan (not yet scheduled): measure the edge with an external TLS probe; enable hybrid key exchange where the
edge supports it; re-enable the hybrid DTLS group once the datagram limit is handled; move update signing to a
post-quantum or hybrid scheme when the tooling is stable. Tokens and stored secrets need no change.
