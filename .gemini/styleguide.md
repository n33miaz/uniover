# Review guide

The project rules live in `README.md`, `SECURITY.md`, `DESIGN.md` and the decision records in `adr/`. This guide only sets review priorities.

## Priorities

1. Security: authentication and authorization gaps, secrets or tokens in logs, responses or query strings, and missing rate limits.
2. Correctness of commands sent to household devices: the right target, the right user, and an audit record.
3. A fixed bug comes with a regression test that fails without the fix.
4. Module boundaries: a module talks to another only through its public `*.Contracts` API or integration events.

## Sensitive areas

- `apps/api/src/Modules/Identity/**`: strong password hashing, short-lived access tokens, rotating refresh tokens in HttpOnly, Secure, SameSite=Strict cookies, token family revoked on reuse. Flag routes without policies, tokens in query strings and missing rate limits on login or refresh.
- `apps/api/src/Modules/Devices/**`: validate the target device on the server; guests never target someone else's PC. Every command is rate-limited and audited (who, origin, target, result).
- `apps/api/src/Modules/**/Persistence/Migrations/**`: applied migrations are immutable; fixes go into new migrations. One schema and history table per module, no cross-schema foreign keys, joins or views.
- `contracts/**`: the source of truth across languages. Agent messages are versioned (`*.v1`); a breaking change is a new version and both stay available.
- `apps/agent/**`: runs on household Windows PCs. Flag file deletion outside the agent directory, forced shutdown, secrets in logs, messages executed without schema validation and inbound listening ports.
- `apps/web/**`: all UI text through `$localize`, generated contract types for HTTP calls, accessible labels, contrast and visible focus.
- `**/*.md`: public text describes the subject and the outcome, with no internal process history, planning codes, personal data or local machine paths.

## Comments

Report defects with a concrete failure scenario (input, state, wrong result). Skip formatting preferences already enforced by the linters and CI.
