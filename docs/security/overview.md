# Security overview: what is verified

Every statement below is backed by a file and line in this repository, or marked **not verified** when the
repository cannot show it. The public landing page only claims what appears as verified here.
Line numbers are approximate and drift as the code changes (the landing page links to `develop`); locate each
statement by the file and the named symbol or setting rather than by the number.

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
| Passkeys           | WebAuthn through the Fido2 library, used to confirm dangerous actions. New credentials may use only **ES256** or **RS256**, both classical public-key signatures. | `.../Identity/Security/WebAuthn.cs` (`PubKeyCredParams`); `adr/0011-autenticacao.md:18` |

## 3. Transport

| Item                                                   | Fact                                                                                                                                                                                                                                                                                                                                                          | Evidence                                                                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HSTS                                                   | `max-age=31536000; includeSubDomains` outside Development.                                                                                                                                                                                                                                                                                                    | `apps/api/src/UniOver.BuildingBlocks.Web/Security/SecurityHeaders.cs:38`, `:49-51`, `:66-68`                                                                                            |
| Browser policy                                         | CSP without `unsafe-inline`, `frame-ancestors 'none'`, `connect-src 'self'`, `nosniff`, `Referrer-Policy: no-referrer`, camera/microphone/geolocation denied.                                                                                                                                                                                                 | `SecurityHeaders.cs:30-36`, `:61-64`                                                                                                                                                    |
| Agent to server                                        | The agent refuses a non-HTTPS API address; plain HTTP is accepted only with `UNIOVER_ALLOW_INSECURE=1` and only for a loopback host (`localhost`, `127.x`, `::1`), and `presence.json` applies the same loopback-only rule to `allow_insecure`; the WebSocket uses a verified TLS context (system trust store) and sends the device token as a bearer header. | `apps/agent/src/uniover_agent/config.py:435-469`; `adapters/presence_files.py:75-90`; `apps/agent/src/uniover_agent/adapters/transport_ws.py:197-213`; `adapters/ssl_contexts.py:21-25` |
| Direct PC channel                                      | WebRTC (DTLS-SRTP, provided by `aiortc`). The DTLS fingerprint travels through the authenticated API channel and an offer without a fingerprint is rejected. With `pc_device_prompt` on, the answer given on the PC belongs to the device key that signed that fingerprint: another key is asked about, an unsigned offer is refused. With it off (default), any device the API authorizes is admitted (ADR 0045). The files channel always checks the key: the first one an allowed device proves is kept with its files permission, another key is asked about and an unsigned offer is then refused; a device that never signed is still accepted by its id. Limit: the `pc.files.*` commands (list, change, begin, cancel) carry only the device id, so a compromised API can send them under an allowed id; closing this needs signed commands, a protocol change.                                                                                                                                                                                                  | `apps/agent/src/uniover_agent/adapters/pc_direct_aiortc.py:10`, `:122`; `core/pc/peer_proof.py`; `core/pc/devices.py` (`check_peer`, `check_known_peer`)                                                                                                                  |
| DTLS key exchange                                      | The agent offers the hybrid post-quantum group `X25519MLKEM768` and classical groups. A peer that uses the hybrid group gets it; Firefox (default settings) and Safari stay **classical**. Certificates and the device proof are classical signatures.                                                                                                        | `apps/agent/tests/test_pc_direct_aiortc.py`                                                                                                                                             |
| TLS at the public edge | TLS terminates at the hosting edge, which is configured in the host panel, not in this repository (`render.yaml:1-12` says so), so this is a measurement and not a setting: TLS 1.3, key exchange **`X25519MLKEM768`** (hybrid: classical and post-quantum together) when the client offers it, `X25519` when it does not, cipher `TLS_AES_256_GCM_SHA384` with that client, certificate and handshake signatures ECDSA (classical). | `node scripts/probe-tls.mjs`, 2026-12-31, OpenSSL 3.5.6, `uniover.onrender.com` |

## 4. Storage

| Item                                 | Fact                                                                                                                                     | Evidence                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Secrets at rest in the database      | Refresh, pairing and device secrets are stored only as SHA-256 hashes; passwords as PBKDF2 hashes.                                       | sections 1 and 2                                                                                            |
| Agent secrets on the PC              | Device token in the Windows Credential Manager (`keyring`); presence token encrypted with machine-scope DPAPI plus fixed entropy.        | `apps/agent/src/uniover_agent/adapters/secret_store_keyring.py:1`; `adapters/presence_files.py:1-8`, `:177` |
| Database encryption at rest, backups | **Not verified.** The database is a managed service (`SECURITY.md` scope section); its disk encryption is not visible in the repository. |                                                                                                             |
| Agent updates                        | A release manifest signed with **Ed25519** (classical public-key) that lists the SHA-256 of the package, with an optional second **ML-DSA-65** (post-quantum) signature, is implemented but **not active**: the lists of trusted keys in the agent are empty. Until it has a key, the agent checks the package against the tree of the commit that GitHub reports over HTTPS. | `apps/agent/src/uniover_agent/adapters/self_update.py` (`MANIFEST_PUBLIC_KEYS`); `adr/0018-manifesto-assinado-do-agente.md:69-83` |

## 5. Post-quantum position

Large quantum computers would break classical public-key schemes (RSA, elliptic curves) through Shor's
algorithm; symmetric ciphers and hashes are only weakened by Grover's algorithm (a 256-bit key keeps about 128 bits of
strength). National plans (NSM-10, CNSA 2.0) target migration of classical public-key crypto by 2035.

Already outside that risk, verified above:

- HMAC-SHA-256 for the access token and the PC ticket (symmetric, 256-bit key).
- SHA-256 for refresh, pairing and device secrets at rest.
- 256-bit random secrets (refresh, device).

Hybrid today, which protects recorded traffic from being decrypted later while either half holds:

- The key exchange with the public address, when the client offers `X25519MLKEM768`. An older client still connects with a
  classical exchange.
- The key exchange of the direct PC channel, when the app's browser uses `X25519MLKEM768` (measured: Chrome and Edge).
  Firefox by default and Safari stay classical, and the certificates and the device proof are classical signatures.

Not everything is post-quantum. The inventory below separates each part; "verified" names the file or the measurement.

| Part | Position | Evidence |
| --- | --- | --- |
| Edge TLS, key exchange | Hybrid `X25519MLKEM768` when the client offers it, classical `X25519` otherwise | **Verified** by measurement: `node scripts/probe-tls.mjs`, 2026-12-31 |
| Edge TLS, certificate | Classical: ECDSA P-256 key and handshake signature, issuer signature ECDSA with SHA-256 | **Verified** by the same measurement |
| Edge to the API process | Inside the hosting provider | **Not verified** |
| Agent to API | Hybrid offered by the agent's own TLS context, classical groups kept as a fallback; it negotiated `X25519MLKEM768` with the public address | **Verified**: `apps/agent/tests/test_ssl_contexts_groups.py`; measured on 2026-12-31 with Python 3.14.10 and OpenSSL 3.5.9. An agent whose Python has an OpenSSL older than 3.5 stays classical |
| API to database | The repository neither sets nor requires a TLS mode; it comes from the connection string in the environment | **Not verified** (`apps/api/src/UniOver.BuildingBlocks.Persistence/ModuleDatabase.cs`, `BuildRuntimeConnectionString`) |
| Android app TLS | The app opens the site over HTTPS in the system WebView, which chooses the groups; cleartext traffic is off | HTTPS only: **verified** (`apps/mobile/capacitor.config.js`, `AndroidManifest.xml`). Key exchange group: **not verified** |
| Server keys: form | Token and ticket keys are symmetric with at least 256 bits; TOTP and climate secrets are encrypted with AES-GCM and 256-bit keys. No ASP.NET Data Protection key ring is configured or used by the code | **Verified**: `JwtKeySet.cs`, `TotpKeyProvider.cs`, `ClimateModuleOptions.cs` (`TryTokenKey`) |
| Server keys: storage | The keys come from environment variables; how the host protects them at rest is not visible here | **Not verified** |
| Update manifest | Ed25519 plus a second ML-DSA-65 (post-quantum) signature over the same bytes: implemented, **not active** (no public key of either kind is embedded) | **Verified**: `self_update.py` (`MANIFEST_PUBLIC_KEYS` and `MANIFEST_PUBLIC_KEYS_PQ` are empty) |
| Unlock and pre-logon proofs | Classical Ed25519; the option is off by default | **Verified**: `UnlockSigningKeys.cs`, `apps/agent/src/uniover_agent/core/pc/unlock_gate.py`, `appsettings.json` (`UnlockApproval`) |
| Device key proofs (session recovery, direct channel) | Classical ECDSA P-256 | **Verified**: `apps/web/src/app/core/auth/device-keys.ts`, `DeviceProof.cs`, `core/pc/peer_proof.py` |
| Passkeys | Classical ES256 or RS256 | **Verified**: `WebAuthn.cs` (`PubKeyCredParams`) |
| Direct PC channel | Hybrid `X25519MLKEM768` offered by the agent; classical with Firefox (default settings) and Safari | **Verified**: `apps/agent/tests/test_pc_direct_aiortc.py`; Chrome, Edge, Chromium and Firefox measured on loopback on 2026-12-31; Safari and the Android WebView **not measured** |
| TVs and other devices | Each maker defines the protocol and its cryptography, and this project cannot change it; some connections on the home network are not encrypted | **Not verified** for each device; no post-quantum claim is made |

The symmetric cipher of each TLS and DTLS connection is negotiated, not pinned in this repository. The measured one
belongs to the client that measured it, so no general AES-256 claim is made.

`scripts/probe-tls.mjs` repeats the edge measurement. It needs OpenSSL 3.5 or later and stops with a clear message when the
program is missing or does not know the hybrid group.

Update signing is ready for a hybrid scheme but protects nothing yet. With both lists empty the agent does not read
the manifest; it checks the downloaded files against the commit tree instead. Once an ML-DSA-65 key is embedded, the
agent requires both signatures, the second one in the separate Release file `uniover-agent-manifest.mldsa65`. The
activation order is in `adr/0018-manifesto-assinado-do-agente.md`. Whether the signing secrets exist is not visible in
the repository.

Plan (not yet scheduled): activate update signing by embedding the public keys, in that order; replace
the site certificate when certificate authorities and browsers support post-quantum signatures; read the TLS mode of the
database connection and the group used by the Android app. Tokens and stored secrets need no change.
