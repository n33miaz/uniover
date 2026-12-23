#!/usr/bin/env bash
# Cases of migrations-changed.sh: whether the migrate job builds and applies the bundles for a deploy.
# Uses a throwaway git repository and a fake gh: no call reaches the GitHub API.
# Usage: bash .github/scripts/migrations-changed.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/migrations-changed.sh"
failures=0
total=0

work="$(mktemp -d)"
# Only the folder mktemp just created (never an empty or outside path).
trap 'case "$work" in */tmp.?*) [ -d "$work" ] && rm -rf -- "$work" ;; esac' EXIT

# The fake gh: the list of completed deploy runs comes from $FAKE_DIR/runs.json (missing file = API error) and the
# jobs of run N from $FAKE_DIR/jobs-N.json (missing file = API error). Every call is logged to $FAKE_DIR/log.
gh() {
  echo "$*" >> "$FAKE_DIR/log"
  case "$2" in
    repos/*/actions/workflows/*/runs\?*) cat "$FAKE_DIR/runs.json" 2>/dev/null ;;
    repos/*/actions/runs/*/jobs\?*)
      local id="${2#*/actions/runs/}"
      cat "$FAKE_DIR/jobs-${id%%/*}.json" 2>/dev/null
      ;;
    *) echo "unexpected call: $*" >&2; return 1 ;;
  esac
}
export -f gh

# A history like a rebase merge: base (deployed) -> web change -> migration -> web change (HEAD).
repo="$work/repo"
git init -q "$repo"
commit() {
  mkdir -p "$repo/$(dirname "$1")"
  echo "$2" >> "$repo/$1"
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -q -m "$2"
  git -C "$repo" rev-parse HEAD
}
base=$(commit apps/web/src/main.ts base)
web1=$(commit apps/web/src/app.ts web)
migration=$(commit apps/api/src/Modules/Tv/UniOver.Modules.Tv/Persistence/Migrations/20261214_Add.cs migration)
head=$(commit apps/web/src/app.ts web-after)
config=$(commit apps/api/src/Modules/Training/UniOver.Modules.Training/Persistence/Configurations/X.cs config)
building=$(commit apps/api/src/UniOver.BuildingBlocks.Persistence/ModuleDesignTimeFactory.cs factory)
packages=$(commit apps/api/Directory.Packages.props packages)
workflow=$(commit .github/workflows/deploy.yml workflow)
domain=$(commit apps/api/src/Modules/Tv/UniOver.Modules.Tv/Features/Handler.cs handler)
agent=$(commit apps/agent/src/x.py agent)
ci=$(commit .github/workflows/ci.yml ci)
selector=$(commit .github/scripts/plan-api-parts.sh selector)
git -C "$repo" checkout -q -b other "$base"
unrelated=$(commit docs/x.md unrelated)
git -C "$repo" checkout -q -

runs() { # runs <id:sha>...: the completed deploy runs, newest first as given
  local items="" pair
  for pair in "$@"; do
    items="${items:+$items,}{\"id\":${pair%%:*},\"head_sha\":\"${pair#*:}\"}"
  done
  printf '{"total_count":%s,"workflow_runs":[%s]}' "$#" "$items" > "$FAKE_DIR/runs.json"
}
migrate_job() { # migrate_job <run id> <conclusion or "none" for a run without the job>
  if [ "$2" = none ]; then
    echo '{"jobs":[{"id":1,"name":"gate","conclusion":"success"}]}' > "$FAKE_DIR/jobs-$1.json"
  else
    printf '{"jobs":[{"id":1,"name":"gate","conclusion":"success"},{"id":2,"name":"migrate","conclusion":"%s"}]}' "$2" > "$FAKE_DIR/jobs-$1.json"
  fi
}

# expect <label> <expected build> <expected baseline> <head sha> [VAR=value...]
expect() {
  local label="$1" build="$2" baseline="$3" sha="$4" status=0 got
  shift 4
  total=$((total + 1))
  : > "$work/output"
  (cd "$repo" && env -u GITHUB_EVENT_NAME -u ALWAYS_BUILD_EVENTS FAKE_DIR="$FAKE_DIR" GH_REPO=owner/repo GH_BRANCH=develop CURRENT_RUN_ID=999 HEAD_SHA="$sha" \
    GITHUB_OUTPUT="$work/output" "$@" bash "$script") > "$work/stdout" 2>&1 || status=$?
  got="$(cat "$work/output")"
  if [ "$status" = 0 ] && [ "$got" = "build=$build
baseline=$baseline" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: exit $status, output '$got'"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}

new_case() {
  FAKE_DIR="$work/fake.$total"
  mkdir -p "$FAKE_DIR"
  : > "$FAKE_DIR/log"
}

new_case; runs "5:$web1"; migrate_job 5 success
expect 'only web changes since the last migrated commit: no bundles' false "$web1" "$web1"

new_case; runs "5:$base"; migrate_job 5 success
expect 'a migration in the middle of a rebase merge builds (HEAD^ alone would miss it)' true "$base" "$head"

new_case; runs "6:$migration" "5:$base"; migrate_job 6 failure; migrate_job 5 success
expect 'a run whose migrate failed is not a baseline' true "$base" "$head"

new_case; runs "6:$migration" "5:$base"; migrate_job 6 none; migrate_job 5 success
expect 'a run that stopped before migrate (release gate) is not a baseline' true "$base" "$head"

new_case; runs "6:$migration" "5:$base"; migrate_job 5 success
echo '{"jobs":[{"id":2,"name":"migrate","conclusion":"success","steps":[{"name":"Stop without migrating (superseded)","conclusion":"success"}]}]}' > "$FAKE_DIR/jobs-6.json"
expect 'a green migrate that stopped because a newer commit replaced it is not a baseline' true "$base" "$head"

new_case; runs "6:$migration" "5:$base"; migrate_job 5 success
echo '{"jobs":[{"id":2,"name":"migrate","conclusion":"success","steps":[{"name":"Stop without migrating (superseded)","conclusion":"skipped"}]}]}' > "$FAKE_DIR/jobs-6.json"
expect 'a migrate whose stop step was skipped is the baseline' false "$migration" "$head"

new_case; runs "6:$migration" "5:$base"; migrate_job 6 skipped; migrate_job 5 success
expect 'a push that stopped at the gate (skipped migrate) is not a baseline' true "$base" "$head"

new_case; runs "999:$migration" "5:$base"; migrate_job 999 success; migrate_job 5 success
expect 'the current run is never its own baseline' true "$base" "$head"

new_case; runs "7:$migration"; migrate_job 7 success
expect 'nothing that touches migrations after the last migrated commit: no bundles' false "$migration" "$head"

new_case; runs "7:$head"; migrate_job 7 success
expect 'a Persistence configuration change builds' true "$head" "$config"

new_case; runs "7:$config"; migrate_job 7 success
expect 'a BuildingBlocks.Persistence change builds' true "$config" "$building"

new_case; runs "7:$building"; migrate_job 7 success
expect 'a central package version change builds' true "$building" "$packages"

new_case; runs "7:$packages"; migrate_job 7 success
expect 'a change to the deploy workflow builds' true "$packages" "$workflow"

new_case; runs "7:$workflow"; migrate_job 7 success
expect 'an API change outside Persistence does not build' false "$workflow" "$domain"

new_case; runs "7:$domain"; migrate_job 7 success
expect 'an agent change does not build' false "$domain" "$agent"

new_case; runs "7:$unrelated"; migrate_job 7 success
expect 'a baseline that is not an ancestor builds' true "$unrelated" "$head"

new_case; runs "7:0123456789012345678901234567890123456789"; migrate_job 7 success
expect 'a baseline missing from the clone builds' true "0123456789012345678901234567890123456789" "$head"

new_case; runs
expect 'no migrated run at all builds' true "" "$web1"

new_case
expect 'listing the runs fails: builds' true "" "$web1"

new_case; runs "5:$web1"
expect 'reading the jobs of a run fails: builds' true "" "$web1"

new_case; runs "5:$web1"; migrate_job 5 success
expect 'SKIP_UNCHANGED=off always builds, without calling the API' true "" "$web1" SKIP_UNCHANGED=off
total=$((total + 1))
if [ ! -s "$FAKE_DIR/log" ]; then
  echo "ok   - SKIP_UNCHANGED=off makes no API call"
else
  echo "FAIL - SKIP_UNCHANGED=off makes no API call"
  failures=$((failures + 1))
fi

# A manual run is the procedure after the database moved back (point-in-time restore, branch reset, manual rollback):
# the deploy history no longer says what the database holds, so it always applies every migration.
new_case; runs "5:$web1"; migrate_job 5 success
expect 'a manual run (workflow_dispatch) always builds' true "" "$web1" GITHUB_EVENT_NAME=workflow_dispatch
new_case; runs "5:$web1"; migrate_job 5 success
expect 'a push run still skips unchanged migrations' false "$web1" "$web1" GITHUB_EVENT_NAME=push
new_case; runs "5:$web1"; migrate_job 5 success
expect 'ALWAYS_BUILD_EVENTS lists the events that always build' true "" "$web1" GITHUB_EVENT_NAME=push 'ALWAYS_BUILD_EVENTS=push workflow_dispatch'
new_case; runs "5:$web1"; migrate_job 5 success
expect 'an empty ALWAYS_BUILD_EVENTS keeps the default (a manual run builds)' true "" "$web1" GITHUB_EVENT_NAME=workflow_dispatch ALWAYS_BUILD_EVENTS=

new_case; runs "5:$web1"; migrate_job 5 success
expect 'the run list is bound to the branch and completed runs' false "$web1" "$web1"
total=$((total + 1))
if grep -q 'actions/workflows/deploy.yml/runs?branch=develop&status=completed' "$FAKE_DIR/log"; then
  echo "ok   - asks deploy.yml runs of the production branch, completed only"
else
  echo "FAIL - asks deploy.yml runs of the production branch, completed only"
  sed 's/^/       /' "$FAKE_DIR/log"
  failures=$((failures + 1))
fi

new_case; runs "7:$domain"; migrate_job 7 success
expect 'a change to the CI workflow builds' true "$domain" "$ci"

new_case; runs "7:$ci"; migrate_job 7 success
expect 'a change to the integration-test selector builds' true "$ci" "$selector"

# Reruns of the migrate job: the newest attempt (highest job id) decides, and only the latest attempts are requested.
rerun_jobs() { # rerun_jobs <run id> <conclusion of job 2> <conclusion of job 3>
  printf '{"jobs":[{"id":2,"name":"migrate","conclusion":"%s"},{"id":3,"name":"migrate","conclusion":"%s"}]}' "$2" "$3" > "$FAKE_DIR/jobs-$1.json"
}
new_case; runs "6:$migration" "5:$base"; rerun_jobs 6 success failure; migrate_job 5 success
expect 'a newer failed migrate attempt hides an older green one' true "$base" "$head"

new_case; runs "6:$migration" "5:$base"; rerun_jobs 6 failure success; migrate_job 5 success
expect 'a newer green migrate attempt wins over an older failed one' false "$migration" "$head"
total=$((total + 1))
if grep -q 'jobs?filter=latest' "$FAKE_DIR/log"; then
  echo "ok   - asks only the latest attempt of the jobs"
else
  echo "FAIL - asks only the latest attempt of the jobs"
  failures=$((failures + 1))
fi

# A malformed path expression is not "no migration changed": it must not skip the bundles.
new_case; runs "7:$web1"; migrate_job 7 success
total=$((total + 1))
status=0
: > "$work/output"
(cd "$repo" && env FAKE_DIR="$FAKE_DIR" GH_REPO=owner/repo GH_BRANCH=develop CURRENT_RUN_ID=999 HEAD_SHA="$head" \
  GITHUB_OUTPUT="$work/output" MIGRATION_PATHS='[' bash "$script") > "$work/stdout" 2>&1 || status=$?
if [ "$status" != 0 ] || [ "$(cat "$work/output")" = "build=true
baseline=$web1" ]; then
  echo "ok   - a malformed MIGRATION_PATHS does not skip the bundles"
else
  echo "FAIL - a malformed MIGRATION_PATHS does not skip the bundles (exit $status, output '$(cat "$work/output")')"
  failures=$((failures + 1))
fi

# Neither does a value with no expression in it.
for blank in ' ' $'\n\n' $' \t\n  '; do
  new_case; runs "7:$web1"; migrate_job 7 success
  expect "a blank MIGRATION_PATHS ($(printf '%q' "$blank")) builds" true "$web1" "$head" MIGRATION_PATHS="$blank"
done

for bad in SKIP_UNCHANGED=maybe MAX_RUNS=0; do
  total=$((total + 1))
  status=0
  (cd "$repo" && env -u GITHUB_EVENT_NAME -u ALWAYS_BUILD_EVENTS FAKE_DIR="$FAKE_DIR" GH_REPO=owner/repo GH_BRANCH=develop HEAD_SHA="$head" GITHUB_OUTPUT="$work/output" \
    "$bad" bash "$script") > /dev/null 2>&1 || status=$?
  if [ "$status" = 1 ]; then
    echo "ok   - invalid $bad fails"
  else
    echo "FAIL - invalid $bad fails (exit $status)"
    failures=$((failures + 1))
  fi
done

echo "$((total - failures))/$total cases passed."
[ "$failures" -eq 0 ]
