#!/usr/bin/env bash
# Cases of nightly-gate.sh: which Nightly run decides a release, when it is re-run once, and what blocks.
# Usage: bash .github/scripts/nightly-gate.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
gate="$here/nightly-gate.sh"
work="$(mktemp -d)"
trap 'rm -f "$work"/*; rmdir "$work"' EXIT
failures=0
total=0

# The fake gh. FAKE_RUNS is the JSON list of runs (unset = API error). Each read of run 7 takes the next line of
# $work/states ("<status> <conclusion> <attempt>"; the last line repeats). `gh run rerun` appends to $work/reruns and
# fails when FAKE_RERUN_FAILS is set. No call reaches the GitHub API.
gh() {
  if [ "$1" = run ] && [ "$2" = rerun ]; then
    echo "$*" >> "$FAKE_DIR/reruns"
    [ -z "${FAKE_RERUN_FAILS:-}" ]
    return
  fi
  case "$2" in
    repos/owner/repo/actions/workflows/nightly.yml/runs\?branch=develop\&per_page=*)
      [ -n "${FAKE_RUNS+x}" ] || return 1
      printf '{"workflow_runs":%s}' "$FAKE_RUNS"
      ;;
    repos/owner/repo/actions/runs/7)
      local line
      line="$(head -n1 "$FAKE_DIR/states")"
      [ "$(wc -l < "$FAKE_DIR/states")" -le 1 ] || sed -i 1d "$FAKE_DIR/states"
      read -r s c a <<< "$line"
      jq -n --arg s "$s" --arg c "$c" --argjson a "$a" '{status: $s, conclusion: (if $c == "none" then null else $c end), run_attempt: $a}'
      ;;
    *) return 1 ;;
  esac
}
export -f gh
export GH_REPO=owner/repo FAKE_DIR="$work" NIGHTLY_POLL_SECONDS=0

# run <id> <event> <status> <conclusion> <attempt>: one entry of the run list.
run() {
  local conclusion="\"$4\""
  [ "$4" = none ] && conclusion=null
  printf '{"id":%s,"event":"%s","status":"%s","conclusion":%s,"run_attempt":%s,"html_url":"https://x/%s"}' \
    "$1" "$2" "$3" "$conclusion" "$5" "$1"
}

# check <expected exit> <expected reruns> <label> <runs JSON or <error>> [state lines...] -- [env...]
check() {
  local expected="$1" expected_reruns="$2" label="$3" runs="$4" status=0 output reruns
  shift 4
  : > "$work/states"
  : > "$work/reruns"
  while [ $# -gt 0 ] && [ "$1" != -- ]; do
    echo "$1" >> "$work/states"
    shift
  done
  [ $# -gt 0 ] && shift
  [ -s "$work/states" ] || echo "completed success 1" > "$work/states"
  local runs_env=(FAKE_RUNS="$runs")
  [ "$runs" = '<error>' ] && runs_env=(-u FAKE_RUNS)
  total=$((total + 1))
  output="$(env -u GITHUB_OUTPUT "${runs_env[@]}" "$@" bash "$gate" 2> /dev/null)" || status=$?
  reruns="$(wc -l < "$work/reruns" | tr -d ' ')"
  if [ "$status" -eq "$expected" ] && [ "$reruns" = "$expected_reruns" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: expected exit $expected and $expected_reruns rerun(s), got exit $status and $reruns: $output"
    failures=$((failures + 1))
  fi
}

ok=$(run 7 schedule completed success 1)
red1=$(run 7 schedule completed failure 1)

check 0 0 'latest completed run green: release goes on' "[$ok]"
check 1 0 'no Nightly run at all blocks' '[]'
check 1 0 'unreadable run list blocks' '<error>'
check 1 0 'latest run red blocks even with an older green one' "[$(run 7 schedule completed failure 2),$(run 6 schedule completed success 1)]"
check 0 1 'red on attempt 1: re-run once, green on attempt 2 passes' "[$red1]" 'completed failure 1' 'in_progress none 2' 'completed success 2'
check 1 1 'red on attempt 1: re-run once, still red blocks' "[$red1]" 'completed failure 1' 'queued none 2' 'completed failure 2'
check 0 1 'timed_out also gets the one rerun' "[$(run 7 workflow_dispatch completed timed_out 1)]" 'completed timed_out 1' 'completed success 2'
check 0 1 'cancelled also gets the one rerun' "[$(run 7 schedule completed cancelled 1)]" 'completed cancelled 1' 'completed success 2'
check 1 0 'already re-run (attempt 2) and red: no second rerun' "[$(run 7 schedule completed failure 2)]"
check 1 0 'NIGHTLY_RETRIES=0 disables the rerun' "[$red1]" -- NIGHTLY_RETRIES=0
check 0 1 'NIGHTLY_RETRIES=2 re-runs a run already on attempt 2' "[$(run 7 schedule completed failure 2)]" 'completed failure 2' 'completed success 3' -- NIGHTLY_RETRIES=2
check 1 1 'a failing rerun command blocks' "[$red1]" -- FAKE_RERUN_FAILS=1
check 1 1 'a rerun that never finishes blocks after NIGHTLY_WAIT_MINUTES' "[$red1]" 'in_progress none 2' -- NIGHTLY_WAIT_MINUTES=0
check 1 1 'a rerun that never starts blocks after NIGHTLY_WAIT_MINUTES' "[$red1]" 'completed failure 1' -- NIGHTLY_WAIT_MINUTES=0
check 1 0 'other conclusions (action_required) block without rerun' "[$(run 7 schedule completed action_required 1)]"
check 0 0 'a first attempt still running is skipped for the latest completed one' "[$(run 8 schedule in_progress none 1),$ok]"
check 0 0 'a rerun in progress is waited for, not skipped' "[$(run 7 schedule in_progress none 2),$(run 6 schedule completed failure 1)]" 'in_progress none 2' 'completed success 2'
check 1 0 'a rerun in progress that ends red blocks' "[$(run 7 schedule in_progress none 2),$(run 6 schedule completed success 1)]" 'completed failure 2'
check 1 0 'pull_request runs do not count' "[$(run 9 pull_request completed success 1),$(run 7 schedule completed failure 2)]"
check 0 0 'NIGHTLY_GATE=off skips the check' '<error>' -- NIGHTLY_GATE=off
check 1 0 'NIGHTLY_GATE with another value blocks' "[$ok]" -- NIGHTLY_GATE=maybe
check 1 0 'a threshold that is not a number blocks' "[$ok]" -- NIGHTLY_RETRIES=one
check 1 0 'NIGHTLY_LOOKBACK=0 blocks' "[$ok]" -- NIGHTLY_LOOKBACK=0

# Outputs: the run id and result reach GITHUB_OUTPUT.
total=$((total + 1))
: > "$work/out"
if FAKE_RUNS="[$ok]" GITHUB_OUTPUT="$work/out" bash "$gate" > /dev/null 2>&1 &&
  grep -qx 'nightly_run=7' "$work/out" && grep -qx 'nightly_result=success' "$work/out"; then
  echo "ok   - outputs nightly_run and nightly_result"
else
  echo "FAIL - outputs nightly_run and nightly_result: $(tr '\n' ' ' < "$work/out")"
  failures=$((failures + 1))
fi

echo "$((total - failures))/$total passed"
[ "$failures" -eq 0 ]
