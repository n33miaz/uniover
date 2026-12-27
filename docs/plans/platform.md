# Platform: improvements for the API, the data and the hosting

What the API, its database and its hosting do today, what primary sources say, and which changes are worth building,
ranked. Nothing here is a decision: a change that touches an [ADR](../../adr/README.md) needs its own ADR first.

A number marked **measured** came from the setup in [How it was measured](#how-it-was-measured). Anything else that was
not proven is marked **hypothesis** and carries the command or the test that would prove it.

## Today

1. One .NET 10 process serves the API and the web app: `apps/api/src/UniOver.Host/Program.cs`, `Dockerfile`.
2. A session lasts 60 days without use and 365 at most, survives a lost cookie through the key of the device, and can be
   listed and ended per device: `Features/Refresh/**`, `Features/Sessions/**`, ADRs 0015, 0037, 0053 and 0054.
3. A passkey confirms dangerous actions. Sign-in uses a password, a second factor when on, or a QR code: ADR 0011.
4. Each computer keeps one WebSocket, with jittered waits from 1 s to 30 s and a 0.2 to 0.5 s return when the server
   restarts: `apps/agent/src/uniover_agent/core/connection.py`, `Features/Agents/AgentHub.cs`.
5. Each module has its own schema, context and migrations; the runtime role cannot change the schema: ADR 0009.
6. Background work sleeps until a signal or a due time, so an idle API lets the database sleep: `OutboxDispatcher.cs`.
7. A daily job deletes expired audit, sessions, diagnostics and invites: `Persistence/Audit/AuditPurge.cs`.
8. A deploy migrates first, then swaps instances after `/health/live` answers: `render.yaml`, [deploy](../deploy.md).
9. The owner sees database size, memory, instance hours, outages and dead letters in the app; logs are JSON, one line per
   request: `Features/Capacity/**`, `RequestLoggingExtensions.cs`.
10. The repository has no scheduled copy of the database and no restore drill.

## What the sources say

Every source below was opened at the commit in [Sources](#sources).

- **Database plan.** The free plan gives 100 compute-hours a month (400 hours at 0.25 CU), 1 GB of storage per project and
  5 GB of network transfer. Past the compute-hours or the transfer, the compute is suspended until the next billing period
  [N1]. The sleep after 5 minutes cannot be turned off, and waking takes a few hundred milliseconds [N1][N2].
- **Going back in time.** The same plan restores up to 6 hours, limited to 1 GB of changes, and keeps one manual snapshot;
  scheduled backups are not included [N1]. The provider suggests `pg_dump` for longer retention and asks for a direct
  connection, not the pooled one [N3].
- **`pg_dump`.** The dump is a consistent snapshot and does not block other work [P1]. It refuses a server newer than its
  own major version [P2]. `pg_read_all_data` is enough to read every table [P3].
- **Locks.** `ALTER TABLE` takes `ACCESS EXCLUSIVE` unless the subform says otherwise [P4]. `lock_timeout` is off by default
  and aborts only a statement that is waiting for a lock [P5].
- **Start.** ReadyToRun lowers the work of the JIT at start and on the first use of each route, at the cost of assemblies
  two to three times larger [D1]. Compiled EF Core models do not support query filters, must be regenerated on each model
  change, and are "typically not worth it" for small models [E1].
- **Migrations.** EF Core 10 again wraps each migration in its own transaction; version 9 used one for all [E2]. The rule
  in `apps/api/README.md` for `NOT VALID` and `VALIDATE` depends on this, and it is right for the version in use.
- **Measuring inside the process.** `MeterListener` reads .NET metrics in process, with no collector or service [D2].
  `pg_stat_statements` loses its numbers each time the compute sleeps [N4], so here it cannot be the only record.
- **Passkeys.** WebAuthn Level 3 is a W3C Recommendation dated 2026-08-25. A site can offer passkeys in the sign-in field
  with conditional mediation, which considers only discoverable credentials, and does not need to ask for the e-mail
  first, so no account is revealed. A signed-in site can send the list of accepted passkeys, and the authenticator hides
  the others [W1].

## Improvements

Ordered by benefit for the person divided by size. Paths are relative to `apps/api/src` unless they start elsewhere.

| # | Improvement and benefit | Evidence | Files | Size | Risk | Undo | Proof |
|---|---|---|---|---|---|---|---|
| 1 | **A copy of the database on the owner's computer, restored on every run.** A mistake noticed the next day can be repaired | Restore reaches back 6 hours [N1]; copy and restore of the 5 schemas took 0.2 s and 0.8 s, no rows (measured) | `scripts/` (new script and test), `docs/restore.md` (new) | Medium | The file holds personal data: it stays on that computer, on an encrypted disk | Delete the script and the files | The script restores into an empty Postgres and compares tables, rows and grants |
| 2 | **Publish with ReadyToRun.** The app returns sooner after a restart | Start 5.0 s to 3.4 s with one processor, 64 s to 44 s with a tenth of one (measured) | `Dockerfile` | Small | Output grows from 28 to 43 MB, idle memory by about 10 MB (measured) | Remove the two options | Time from start to the first 200 of `/health/live`, before and after |
| 3 | **A lock limit for migrations.** A migration that has to wait no longer freezes the app | One waiting `ALTER TABLE` held a plain read for 4.5 s; with a 1 s limit, 0.6 s (measured) | `apps/api/scripts/migrate-all.sh` | Small | A busy table fails the deploy: the old version stays up and the run is repeated | Remove the variable | Hold a lock, run the script, see `55P03` and the table unchanged |
| 4 | **Sign in with a passkey.** One touch instead of password and code, on a new device or after 365 days | [W1]; registration already requires user verification | `Modules/Identity/**/Features/PasskeyLogin` (new), `Security/WebAuthn.cs`, `apps/web/src/app/core/auth` | Medium | A new anonymous route: it needs the rate limit, the lockout, pause and audit rules of the password route | Turn the option off | Integration tests of each refusal, and a browser test with a virtual authenticator |
| 5 | **Show the hours the database was awake.** The owner learns of the limit before the app stops | The database stops when 100 compute-hours end [N1]; the card measures size, memory and server hours only | `Modules/Identity/**/Features/Capacity` | Small | It is an estimate; the provider's panel is the truth | Remove the metric | Unit test with a fake clock; compare one week with the panel |
| 6 | **Delete delivered events from the outbox.** Old events stop using the 1 GB | Only one event type is purged (`TvDirectUsedRetention.cs`); 100,000 delivered events use 40 MB (measured, synthetic) | `UniOver.BuildingBlocks.Messaging`, the three modules with an outbox | Small | A short period would remove what helps an investigation: keep 30 days | Remove the job | Test: delivered and old goes, pending and recent stay |
| 7 | **Retry the first database contact sooner.** Pending events leave right after a slow start | With a tenth of a processor the first contact passed the 5 s limit in 6 of 6 starts (measured), and the next try waits 30 s | `OutboxDispatcher.cs` | Small | More tries with the database down: only the first two are short | Restore the constant | Unit test of the waits: 2 s, 5 s, then 30 s doubling as today |
| 8 | **Show the slowest routes and queries.** A slow screen gets a cause without reading logs | [D2][N4]; the log warns only above 3 s and nothing adds the values up | `UniOver.BuildingBlocks.Web/Logging`, `UniOver.BuildingBlocks.Persistence`, `apps/web/.../settings/system.page.ts` | Medium | Memory: keep fixed buckets per route pattern, never a URL or a parameter | Remove the listener | Test with known durations; memory before and after 10,000 requests |
| 9 | **Move the computers before the old instance stops.** Commands do not wait during a deploy | Both ends exist, and `AgentHub.NotifySwapAsync` has no caller | `Features/Agents/AgentHub.cs`, `DeploymentVersionExtensions.cs` | Medium | A false notice makes a computer reconnect once | Turn the option off | Two local instances behind a proxy, one agent, a command every 100 ms: count failures |
| 10 | **Tell the phone which passkeys are valid.** A removed passkey is no longer offered | [W1]; no call to the signal methods in `apps/web` | `apps/web/src/app/modules/settings/security-section.ts` | Small | A list that misses a valid passkey hides it: send only a complete, fresh list | Remove the call | Unit test of the list, including a failed read that sends nothing |
| 11 | **Direct TLS to the database.** One round trip less per new connection | Supported by the provider, whose example goes from 0.87 s to 0.75 s [N2]; the driver in use (10.0.4) has the option | `UniOver.BuildingBlocks.Persistence/ModuleDatabase.cs` | Small | An unsupported server refuses the connection: make it an option, off by default | Turn the option off | **Hypothesis**: time 20 new connections in each mode against a test branch |

Notes for the rows that are easy to get wrong:

- **1.** Transfer is counted by the provider, so a copy near 1 GB once a week uses about 4 GB of the 5 GB; run it weekly
  and warn above 500 MB. Never store the copy in this repository or in its workflow artifacts: both are public.
- **4.** ADR 0011 refused a passkey on *every* sign-in because of friction. This one is optional and sits beside the
  password, so the ADR needs an addition, not a reversal. The rules for the second factor belong to that addition. Passkeys
  are registered with `ResidentKey: Preferred`, so some may not appear in the list: those people keep the password.
- **5.** The process knows when it last used the database. Awake time is the union of 5-minute windows after each use, times
  0.25 CU, stored with the daily sample. Work done by a deploy or by hand is not seen.
- **9.** The trigger can be the old instance reading the public `/health/version` once traffic moves, with a random
  instance id added to the answer. It needs no port, secret or query. **Hypothesis**: the host sends public requests to the
  new instance before it stops the old one; the ids logged during one deploy prove it.

## What already exists

- Recovery of a session after a lost answer or cookie, a list of devices with remote sign-out, and passkey names.
- Reconnection with jitter, a grace period for presence, and commands that wait for a computer that is coming back.
- Start with the database down: the process answered in 6.7 s and gave 503 on sign-in in 0.1 s (measured).
- Rules that stop a migration from checking old rows under an exclusive lock: `MigrationLockRulesTests`.
- Warnings before the storage or memory limit, with the growth of the last 30 days.
- An index behind every foreign key in the five schemas (measured on the catalog).

## Looked at and refused

| Idea | Why not |
|---|---|
| Compiled EF Core models | With ReadyToRun on, 3.2 and 3.3 s against 3.3 to 3.4 s: no clear gain (measured). One of the five contexts has a query filter, and generation failed for it |
| Turning off dynamic PGO | 3.1 and 3.4 s in repeated starts with ReadyToRun, inside the noise (measured) |
| `GCConserveMemory` | Idle memory stayed at 203 MB with level 5 (measured), and the process is far from 512 MB |
| Native AOT | The API builds EF Core models and queries at run time; a rewrite for a start that happens a few times a day |
| Pooling of `DbContext` | It saves less than half a millisecond per context [E1], and pooled contexts keep state between requests |
| Deleting used tokens of a live session | One session renewed every 10 minutes for a year uses 28 MB (measured, synthetic), but those rows are what detects a copied token |
| Removing `ix_refresh_tokens_family_id` alone | The index on family and date covers it, but it is 0.4 MB in 52,560 rows. Drop it in the next Identity migration |
| Scheduled copy in a hosted workflow or bucket | It hands personal data to one more party |
| Paid plan, second instance, message broker | Not free, or no measured need; the background work assumes one instance |
| Hosted metrics or error service | It sends usage data to a third party; row 8 covers the need |
| `LISTEN`/`NOTIFY` between instances | Not supported by the pooled connection [N5], and an open connection keeps the database awake |
| Keeping the database awake | 730 hours at 0.25 CU are 182 compute-hours, above the 100 of the plan |

## The first three to build

Each request below stands alone.

### 1. Copy and restore drill

> Create `scripts/backup-database.mjs` and its test. It runs on the owner's computer and never in a workflow. It reads the
> connection from the environment variable `UNIOVER_BACKUP_CONNECTION` and never prints it. The role in it can only read
> (`pg_read_all_data`), and the address is the direct one, not the pooled one. Steps: (1) refuse a destination inside a git
> repository; (2) run `pg_dump --format=custom` with a client of the same major version as the server or newer, into a
> temporary name; (3) restore it with `--no-owner` into a new, empty local Postgres of the same major version, where the role `uniover_app`
> was created first; (4) from both sides, compare the list of tables and the applied migrations of each module, and check
> that the restored tables have at least the rows of the previous copy minus 10%, with a clear message when they do not;
> (5) check that `uniover_app` still cannot delete from `identity.login_audit`; (6) only then give the file its final name
> and keep the newest 8. Any failure leaves the older copies untouched and exits with an error. Warn when the database is
> above 500 MB, because each copy counts against the 5 GB of monthly transfer. Write `docs/restore.md` with the steps to
> create the read-only role, schedule the script weekly, and restore for real, including `DEPLOY_SKIP_UNCHANGED_MIGRATIONS`
> from ADR 0035. Done when the test copies and restores a database created from the real migrations, and fails if a table is
> dropped before the comparison.

### 2. Publish with ReadyToRun

> In the `api` stage of `Dockerfile`, publish with `-r linux-x64 --self-contained false -p:PublishReadyToRun=true`. Change
> nothing else: the final image still runs `dotnet UniOver.Host.dll`. Build the image before and after, start each one five
> times against the same migrated Postgres with one processor and 512 MB, and report the median time until `/health/live`
> answers 200, the idle memory and the image size. Accept if the start is at least 20% faster and idle memory grows less
> than 30 MB. Check that `/health/version`, a sign-in and a WebSocket connection work in the new image.

### 3. Lock limit for migrations

> In `apps/api/scripts/migrate-all.sh`, export `PGOPTIONS` with `-c lock_timeout=5s` before the loop, keeping any value that
> is already there; Npgsql reads this variable. Let `UNIOVER_MIGRATIONS_LOCK_TIMEOUT` change the time and refuse a value that
> is not a number followed by `ms` or `s`. When a bundle fails, try that bundle again up to two more times, 10 s apart, only
> if its output has `55P03`; any other error stops at once. Write the test first: hold `ACCESS SHARE` on a table in a second
> connection, run the script with a migration that alters the table, and see it fail in seconds with the table unchanged;
> release the lock and see the next try pass. Migrations that use `suppressTransaction` must stay safe to repeat, as
> `apps/api/README.md` already asks. Say in that file what a deploy stopped by this limit looks like and that repeating it is
> safe. Before the merge, run `SHOW lock_timeout` through the provider's direct connection with the same variable set.

## How it was measured

On 2026-12-27, commit `c1f64f1`, Linux with 4 processors, .NET 10.0.16, Postgres 16 on the same machine, all migrations
applied, no real data. The process ran with a 512 MB memory limit and a processor quota of 100% or 10%. The time goes from
launch to the first 200 of `/health/live`. The 10% case stands for a very small server; it is not a claim about the host.

| Build | One processor, seconds | A tenth of one, seconds | Idle memory |
|---|---|---|---|
| Today | 5.5, 5.0, 4.9 | 66.9, 61.1 | 193 to 197 MB |
| ReadyToRun | 3.3, 3.4, 3.4 | 44.9, 42.9 | 203 to 222 MB |

Not measured, with what would prove it:

- **Hypothesis:** the host compresses the web app before sending it. `curl -sI -H 'Accept-Encoding: br' <app>/main-<hash>.js`.
- **Hypothesis:** one instance holds 100 computers within the memory limit. A script that opens 100 paired WebSockets against
  a local instance and records memory and the time of `/health/live`.
- **Hypothesis:** the outbox is a visible part of the storage. `SELECT type, count(*) FROM tv.outbox_messages GROUP BY type`.
- The documentation of the server host could not be opened, so what this text says about it comes from `render.yaml` and
  [deploy](../deploy.md).

## Sources

All read on 2026-12-27, in the public repositories that hold them.

| Id | Source |
|---|---|
| N1 | Neon, [Plans](https://github.com/neondatabase/website/blob/da9cc7e79fd2401191e417c2a3b1ae525c06c33f/content/docs/introduction/plans.md) |
| N2 | Neon, [Connection latency and timeouts](https://github.com/neondatabase/website/blob/da9cc7e79fd2401191e417c2a3b1ae525c06c33f/content/docs/connect/connection-latency.md) |
| N3 | Neon, [Automate pg_dump backups](https://github.com/neondatabase/website/blob/da9cc7e79fd2401191e417c2a3b1ae525c06c33f/content/docs/manage/backup-pg-dump-automate.md), 2026-11-04 |
| N4 | Neon, [pg_stat_statements](https://github.com/neondatabase/website/blob/da9cc7e79fd2401191e417c2a3b1ae525c06c33f/content/docs/extensions/pg_stat_statements.md) |
| N5 | Neon, [Connection pooling](https://github.com/neondatabase/website/blob/da9cc7e79fd2401191e417c2a3b1ae525c06c33f/content/docs/connect/connection-pooling.md) |
| P1 | PostgreSQL 18, [SQL dump](https://github.com/postgres/postgres/blob/0e333aa01722b1e77bf269987410cbe20076dd74/doc/src/sgml/backup.sgml) |
| P2 | PostgreSQL 18, [pg_dump](https://github.com/postgres/postgres/blob/0e333aa01722b1e77bf269987410cbe20076dd74/doc/src/sgml/ref/pg_dump.sgml) |
| P3 | PostgreSQL 18, [Predefined roles](https://github.com/postgres/postgres/blob/0e333aa01722b1e77bf269987410cbe20076dd74/doc/src/sgml/user-manag.sgml) |
| P4 | PostgreSQL 18, [ALTER TABLE](https://github.com/postgres/postgres/blob/0e333aa01722b1e77bf269987410cbe20076dd74/doc/src/sgml/ref/alter_table.sgml) |
| P5 | PostgreSQL 18, [lock_timeout](https://github.com/postgres/postgres/blob/0e333aa01722b1e77bf269987410cbe20076dd74/doc/src/sgml/config.sgml) |
| D1 | .NET, [ReadyToRun](https://github.com/dotnet/docs/blob/25862682b8bbf636580ab70f6b28eb39bac8b08a/docs/core/deploying/ready-to-run.md), 2021, still the current page |
| D2 | .NET, [Collect metrics](https://github.com/dotnet/docs/blob/25862682b8bbf636580ab70f6b28eb39bac8b08a/docs/core/diagnostics/metrics-collection.md), 2026-10-20 |
| E1 | EF Core, [Advanced performance](https://github.com/dotnet/EntityFramework.Docs/blob/ad432fe7d0959af1681b593b7a59eb56a9573941/entity-framework/core/performance/advanced-performance-topics.md) |
| E2 | EF Core, [Breaking changes in 9](https://github.com/dotnet/EntityFramework.Docs/blob/ad432fe7d0959af1681b593b7a59eb56a9573941/entity-framework/core/what-is-new/ef-core-9.0/breaking-changes.md) and [What's new in 10](https://github.com/dotnet/EntityFramework.Docs/blob/ad432fe7d0959af1681b593b7a59eb56a9573941/entity-framework/core/what-is-new/ef-core-10.0/whatsnew.md) |
| W1 | W3C, [Web Authentication Level 3](https://github.com/w3c/webauthn/blob/2769f8cc0573b64b46c466ed3c84b087f59f74d3/index.bs), 2026-08-25 |
