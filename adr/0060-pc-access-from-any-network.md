# 0060. Reach the PC from any network

- **Status:** Proposed (API implemented, off by default; agent and client pending)
- **Date:** 30/12/2026

## Context

The direct WebRTC channel currently uses local addresses and optional VPN ranges. That excludes ordinary mobile data and networks that cannot route to the PC. The owner requires remote access without making a VPN a prerequisite. The screen and typing channel must remain end-to-end encrypted; the API may signal but may not see media or input.

## Decision

Use browser and agent ICE configuration with direct ICE first and hosted TURN as fallback. Recommend Cloudflare Realtime TURN, with a service-side monthly ceiling on the credentials issued, estimated below its free allowance. No TURN credential is issued until the owner creates the service account and provides the server-side key. VPN remains an optional path.

The API issues short-lived TURN credentials only after the existing account, PC access, approved-device, passkey/step-up and session checks succeed. Each answer carries an opaque grant id. The offer of the PC channel names it, and the API binds the credential to that channel once, only for the same account, login session and PC. An offer without the id takes no credential, a TV-only, screen or files channel cannot take one, and an id that cannot be used gets one answer whatever the reason. The credential is revoked when that channel closes. Credentials expire promptly, and are never sent to the agent or stored in the client. WebRTC DTLS-SRTP/DataChannel encryption remains between phone and PC; TURN forwards ciphertext. The API records open, close, refusal, quota-stop and credential-issuance events without SDP, credentials, screen frames or keystrokes. Per-account and per-PC concurrent-session and issuance limits apply. A server-side switch disables remote ICE/TURN issuance and closes or refuses new remote sessions.

### The monthly ceiling is an estimate

`MonthlyGigabytes` limits how many credentials are issued, not the bytes relayed. Each credential reserves 12 GB, which is one 100 Mbps stream for its whole validity. The provider takes no byte limit with a credential and does not enforce that rate as a cap, so real use can pass the ceiling and the free allowance, and the provider can charge for the excess. Other use of the same provider account is not counted either.

For that reason `Enabled` alone issues nothing. `AcceptEstimatedCeiling` (default `false`) records that the owner accepts this risk; without it every request ends as switched off and the API writes a warning when it starts.

### Implementation status

Checked against `develop` on 31/12/2026.

- **API: implemented.** `POST /api/v1/pc/rtc/ice` issues the relay credential with the checks, estimated ceiling, limits, channel binding, revocation and audit above. The switch is off by default. Turning it off stops new credentials only: it does not close open channels or revoke their credentials, unlike the closure described in the decision and in the security model.
- **Agent acceptance: pending.** The agent still drops every candidate and peer outside the LAN and the extra ranges, so a relayed peer cannot connect. The screen and file workers are built with no ICE server. Until relayed peers can be authorised, it refuses to start with a non-empty `pc_direct_ice_servers`. That authorisation is not designed here.
- **Client: pending.** No client asks the API for a credential or sends a grant id; the web app's ICE server list is empty.

**Do not enable the API switch yet** (`Modules__Devices__RemoteIce__Enabled` with `AcceptEstimatedCeiling`): issued credentials would spend quota and could not connect anyone.

## Options

| Option | Mobile data | UDP-blocking networks | Delay | Server load | Free allowance and end behavior | Privacy |
|---|---|---|---|---|---|---|
| STUN only | Often, when NAT mappings permit | No guarantee; STUN does not relay | Lowest when direct succeeds | Minimal | Cloudflare STUN is unlimited and free; no quota stop | STUN sees IP metadata; media stays peer-to-peer and encrypted |
| Hosted TURN (recommended) | Yes, subject to carrier reachability | Usually via TCP/TLS on ports 80/443; a network that blocks or intercepts these can still refuse it | Adds relay path; provider says nearest anycast location, with no product-specific latency guarantee | Provider relays media; UniOver API only issues credentials | Cloudflare Realtime: first 1,000 GB/month free, shared with SFU; then $0.05/GB egress. UniOver stops issuance at its own lower, estimated threshold; direct ICE may continue, strict-network access then stops. No card or paid use is permitted ([provider product page](https://www.cloudflare.com/products/turn-sfu/)). [Pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/) and [TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/), checked 30/12/2026 | Provider sees connection metadata and ciphertext, not screen/input plaintext; WebRTC encryption is required above TURN |
| Self-hosted TURN | Yes if the server is reachable | Yes with configured TCP/TLS listeners and reachable ports | Depends on server location and capacity | Owner-operated relay, bandwidth and maintenance | coturn is open source, but hosting and bandwidth are not free; excluded until a free, already available host is proven | Operator sees metadata and ciphertext; WebRTC encryption remains end-to-end |
| Encrypted media through current API | Yes when API is reachable | Yes over existing HTTPS/WebSocket path | Extra application hops and congestion; likely highest | API becomes a high-bandwidth media relay and requires capacity changes | Current API has no documented free media allowance; cannot promise it stays free. Excluded | API sees ciphertext if end-to-end encryption is correctly layered, plus traffic metadata |

Cloudflare's documented credential endpoint accepts a TTL from 60 seconds to 48 hours and returns ICE server entries. Credentials are generated by the backend; the long-lived TURN key stays server-side. [Credential generation](https://developers.cloudflare.com/realtime/turn/generate-credentials/), checked 30/12/2026. The provider's free allowance is large but does not prove that every session is free forever; the local stop is mandatory, and it is an estimate.

## Security model

- **Unauthorized account or PC:** existing account authorization, PC ownership/permission, approved-device proof and passkey rules remain prerequisites. A TURN credential is issued only for the checked PC/session; possessing it alone does not authorize an application session.
- **Credential theft/replay:** short TTL, one-session binding, issuance and concurrency quotas, revocation on close/revoke, and no credential logging.
- **Relay/provider compromise:** relay learns IPs, timing and volume, but receives WebRTC ciphertext. Never fall back to plaintext or terminate DTLS at the API.
- **Quota abuse or exhaustion:** account and global ceilings stop credential issuance at an estimate below the provider's free threshold; audit the stop. Real use can still pass it (see above). New direct sessions may still work, but relay-only network paths are unavailable until the allowance resets or the owner authorizes a new no-cost plan.
- **Emergency stop:** a server-side feature flag refuses new remote ICE credentials. Existing session closure is attempted; credential expiry is the backstop.

## Consequences

The user installs/configures only UniOver. A VPN can remain configured, but it is not required. The feature depends on the provider, its free allowance, and its ports being reachable. Before production, the API needs quota accounting, a lower-than-provider ceiling, an explicit acceptance that this ceiling is an estimate, per-account limits, audit events and an owner-operated disable switch. The account/key setup is an owner action and is not performed by this change.

## Alternatives considered

- STUN only: no relay for symmetric NAT or restrictive UDP networks.
- Self-hosted coturn: no service fee for the software, but hosting, bandwidth and operations are not guaranteed free.
- Sending media through the current API: reuses a reachable path but changes its bandwidth, cost and scaling profile.
- Tailscale-only: rejected as a requirement; it remains an optional user choice.
