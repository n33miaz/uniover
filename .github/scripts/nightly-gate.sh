#!/usr/bin/env bash
# Release gate: a release publishes only when the latest completed Nightly run on the branch succeeded.
#
# Input (environment variables, every threshold has a default):
#   GH_TOKEN, GH_REPO        token (actions: write, for the rerun) and owner/repo
#   NIGHTLY_GATE             on (default) or off: off skips the check with a warning
#   NIGHTLY_BRANCH           branch whose Nightly counts (default develop)
#   NIGHTLY_WORKFLOW         workflow file (default nightly.yml)
#   NIGHTLY_RETRIES          automatic reruns of the failed jobs before the run counts as red (default 1; 0 disables).
#                            Counted by run_attempt, so re-running the Deploy never retries a real failure again.
#   NIGHTLY_WAIT_MINUTES     how long to wait for a rerun to finish (default 60; keep below the gate job timeout)
#   NIGHTLY_POLL_SECONDS     seconds between status reads while waiting (default 60)
#   NIGHTLY_LOOKBACK         how many recent runs to read (default 20)
#
# Output: `nightly_run=<id>` and `nightly_result=success|skipped` on stdout and in GITHUB_OUTPUT when it exists.
# Exit 0 lets the release go on; exit 1 blocks it with an ::error:: naming the run.
#
# Rules:
#   - Runs of the pull_request event do not count. The run chosen is the newest one that is completed, or that is
#     being retried (run_attempt > 1): a retry in progress is waited for, never skipped in favour of an older run.
#   - success passes. failure, timed_out or cancelled with run_attempt <= NIGHTLY_RETRIES gets `gh run rerun --failed`
#     once and is waited for; any other conclusion, no run at all or an unreadable API blocks.
set -euo pipefail

gate="${NIGHTLY_GATE:-on}"
branch="${NIGHTLY_BRANCH:-develop}"
workflow="${NIGHTLY_WORKFLOW:-nightly.yml}"
retries="${NIGHTLY_RETRIES:-1}"
wait_minutes="${NIGHTLY_WAIT_MINUTES:-60}"
poll="${NIGHTLY_POLL_SECONDS:-60}"
lookback="${NIGHTLY_LOOKBACK:-20}"
repo="${GH_REPO:?GH_REPO is required}"

emit() {
  printf '%s\n' "$@"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then printf '%s\n' "$@" >> "$GITHUB_OUTPUT"; fi
}

block() {
  echo "::error::$1"
  exit 1
}

case "$gate" in
  on) ;;
  off)
    echo "::warning::NIGHTLY_GATE=off: this release does not check the Nightly run."
    emit nightly_run= nightly_result=skipped
    exit 0
    ;;
  *) block "NIGHTLY_GATE must be on or off, got '$gate'." ;;
esac
for pair in "NIGHTLY_RETRIES=$retries" "NIGHTLY_WAIT_MINUTES=$wait_minutes" "NIGHTLY_POLL_SECONDS=$poll" "NIGHTLY_LOOKBACK=$lookback"; do
  [[ "${pair#*=}" =~ ^[0-9]+$ ]] || block "${pair%%=*} must be a whole number, got '${pair#*=}'."
done
[ "$lookback" -ge 1 ] || block "NIGHTLY_LOOKBACK must be at least 1."

runs_url="repos/$repo/actions/workflows/$workflow/runs?branch=$branch&per_page=$lookback"
if ! runs="$(gh api "$runs_url")"; then
  block "could not read the $workflow runs of $branch: the release stays blocked."
fi
run="$(jq -c '[.workflow_runs[]? | select(.event != "pull_request")
  | select(.status == "completed" or .run_attempt > 1)] | first // empty' <<< "$runs")" ||
  block "could not parse the $workflow runs of $branch."
[ -n "$run" ] || block "no completed $workflow run on $branch in the last $lookback runs: run the Nightly first."

id="$(jq -r .id <<< "$run")"
url="$(jq -r .html_url <<< "$run")"

read_run() {
  gh api "repos/$repo/actions/runs/$id" | jq -r '"\(.status) \(.conclusion // "none") \(.run_attempt)"'
}

# Waits until the run is completed or NIGHTLY_WAIT_MINUTES ran out; sets state to "<status> <conclusion> <attempt>".
# Not run in a subshell, so a block inside it ends the script with its message on stdout.
wait_run() {
  local deadline=$((SECONDS + wait_minutes * 60))
  while :; do
    state="$(read_run)" || block "could not read Nightly run $id while waiting for it: $url"
    [ "${state%% *}" != completed ] || return 0
    [ "$SECONDS" -lt "$deadline" ] || block "Nightly run $id did not finish within $wait_minutes minutes: $url"
    sleep "$poll"
  done
}

state="$(jq -r '"\(.status) \(.conclusion // "none") \(.run_attempt)"' <<< "$run")"
if [ "${state%% *}" != completed ]; then
  echo "Nightly run $id is being retried (attempt ${state##* }), waiting for it: $url" >&2
  wait_run
fi

read -r _ conclusion attempt <<< "$state"
case "$conclusion" in
  failure | timed_out | cancelled)
    if [ "$attempt" -le "$retries" ]; then
      echo "::warning::Nightly run $id ended $conclusion on attempt $attempt: re-running its failed jobs: $url"
      gh run rerun "$id" --failed -R "$repo" > /dev/null || block "could not re-run Nightly run $id: $url"
      # The rerun is registered asynchronously: wait until the run reports the new attempt before reading its status.
      deadline=$((SECONDS + wait_minutes * 60))
      until state="$(read_run)" && [ "${state##* }" -gt "$attempt" ]; do
        [ "$SECONDS" -lt "$deadline" ] || block "Nightly run $id never started its rerun: $url"
        sleep "$poll"
      done
      wait_run
      read -r _ conclusion attempt <<< "$state"
      [ "$conclusion" = success ] && echo "::warning::Nightly run $id passed only on attempt $attempt (flaky): $url"
    fi
    ;;
esac

[ "$conclusion" = success ] ||
  block "the latest Nightly run on $branch ($id, attempt $attempt) ended $conclusion: fix it before releasing: $url"
echo "Nightly run $id on $branch succeeded (attempt $attempt): $url" >&2
emit "nightly_run=$id" nightly_result=success
