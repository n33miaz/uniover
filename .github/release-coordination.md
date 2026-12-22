# Release candidates

Run `node .github/scripts/auto-release-gate.mjs` from a checkout at the current
`origin/develop` with tags fetched, using the existing authenticated GitHub CLI
session. The Release candidate workflow runs the same check and
puts its result in the Actions run summary. GitHub loads the scheduled workflow
from the default branch. While the file is only on `develop`, use the local
command during the coordination round.

The gate suggests a patch, or a minor when any commit in the range is a
conventional `feat`. It reports a commit only when files under the agent module
changed since the last published release, and gives the published baseline, the
commit SHA and the Nightly run ID. It also needs a successful Deploy and a
published Release for the previous release commit. A regular push Deploy can end
without publishing.

The gate looks for the newest `develop` commit since the last tag with both a
green push CI and a green manual Nightly, among the last 60 commits
(`CANDIDATE_SEARCH_LIMIT`, 1 to 100; the scheduled workflow uses the default).
There are three results:

- **Awaiting audit**: that commit is the tip. It is a release candidate.
- **Merge hold required**: that commit is older than the tip. The summary gives
  both SHAs and how many commits separate them. It is not a release candidate:
  the release PR merges into `develop`, so the release would also contain the
  commits after it. Follow "Merge hold" below.
- **Waiting**: the summary names what is missing: no green push CI, no manual
  Nightly, or the run that failed.

A failed run holds every older commit until a newer commit has both checks
green. A later green push CI alone does not release them, because it skips the
areas it did not touch. A run that was interrupted or is being retried counts as
failed. A run cancelled while still in the queue tested nothing and is ignored.

By default nothing delays an eligible candidate: a release is proposed as soon
as an agent change is merged and Nightly on the exact tip is green. Two optional
settings add a pause and are off unless set explicitly. `MIN_GREEN_HOURS` (hours
CI and Nightly must have been green; default 0) and `MAX_RELEASES_PER_DAY`
(stable releases per rolling 24 hours; default 0 means no cap). In Actions set
the repository variables `AUTO_RELEASE_MIN_GREEN_HOURS` and
`AUTO_RELEASE_MAX_PER_DAY`. `AUTO_RELEASE=off` pauses the schedule.

## Merge hold

The audited range must match what is released. When the green commit is older
than the tip:

1. Stop merges into `develop`.
2. Get a green push CI and a green manual Nightly on the tip. The audit can
   start with the range up to the green commit, but must reach the tip.
3. Run the gate again. Go on only when it reports the tip as awaiting audit, and
   keep the hold until the release is published. If merges resume earlier, start
   again.

## Release sequence

1. In the existing coordination round, have an independent security reviewer
   from a different model family audit the range from the published baseline
   to the proposed tip with a threat model. Resolve High and Medium security
   findings before release. Complete the required general review for a minor
   release. A candidate summary carries no audit verdict.
2. Refresh the checkout and rerun the gate before preparing or merging the
   release PR. Check that the audited baseline and tip still match. A changed
   range needs fresh Nightly and audit evidence. With the release PR open, the
   gate reports its priority and prints the current evidence once all checks
   pass. Verify the PR still uses that base and version bump before merging.
   Refresh a stale PR through coordination.
3. Prepare the version on `chore/release-x.y.z` from the approved tip with
   `node scripts/release-version.mjs --prepare patch` or
   `node scripts/release-version.mjs --prepare minor`, as suggested, and run
   `node scripts/release-version.mjs --verify`. The coordinator
   uses the clone's configured owner identity for both author and committer
   and the already authenticated GitHub account for the release PR to
   `develop`.
4. Merge the release PR first through
   `C:\dev\_relatorios\revezamento\juntar-pr.ps1 -Projeto uniover -PR <number>`.
   Keep holding other merges until Deploy for the release merge SHA has finished and
   the tag and GitHub Release are published. If publication fails, resolve it
   through the existing Deploy procedure.
