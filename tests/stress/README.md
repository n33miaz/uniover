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
- `session-soak.mjs [--fast] [--wait-min 11]`: signs in a throwaway guest account it inserts itself (random `@example.test`
  e-mail, removed at the end; needs `docker exec` access to the local Postgres container, `--pg-container` default
  `uo-stress-pg`), idles past the access token lifetime, drops one refresh response on purpose, recovers with the device
  key proof and checks the next authenticated call works without a new sign-in. Prints PASS/FAIL with timings, exit 1 on
  FAIL, 2 when it could not run. Default wait is 11 minutes (against the default 10 minute access token); `--fast` idles
  only access lifetime + `--skew-sec` (30) + `--margin-sec` (5), so start the API with `start-api.ps1 -AccessMinutes 1`
  for a run of about 95 seconds. Other parameters: `--base`, `--pg-user`, `--pg-db`, `--pg-schema`, `--recover-delay-sec`
  (4, above the 3 s reuse grace), `--keep-account`.
