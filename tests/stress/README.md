# Stress scripts

Local-only load, race, chaos and exploratory scripts. Never point them at production.

Setup: a Postgres with the module migrations applied (owner role `uniover_owner`, app role `uniover_app`, port 55432),
a built PWA in `apps/web/dist/web/browser`, and Node 22+.

- `start-api.ps1` / `stop-api.ps1`: run the API hidden (`-RelaxLimits` lifts rate limits, `-Webroot <dir>` serves the
  built PWA in Staging, `-AccessMinutes 1` shortens the access token).
- `api-load.mjs <login|mix|refresh-race|sse|tokens|ratelimit> --n 100 --secs 30`: concurrent sessions, latency p50/p95/p99.
- `pairing-load.mjs`: concurrent pairing start and poll.
- `api-fuzz.mjs`: malformed inputs; any 5xx is a defect.
- `chaos-api.mjs`: polls a session and prints state transitions while the API or database is restarted.
- `e2e-explore.mjs [--browser chromium|webkit] [--quick]`: phone widths 360/390/412 and desktop, two tabs, token expiry,
  offline and online. WebKit does not store `Secure` cookies on `http://127.0.0.1`, so use Chromium for signed-in flows.
