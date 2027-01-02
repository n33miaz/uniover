#!/usr/bin/env bash
# Cases of the grouping of close publications (DEPLOY_GROUP_MINUTES in release-gate.sh) and of the longest a superseded
# push lets the site go without one (DEPLOY_MAX_STALE_MINUTES), on a fake clock: nothing sleeps and no call reaches the
# GitHub API.
# Usage: bash .github/scripts/deploy-group.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export GATE_SCRIPT="$here/release-gate.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
total=0

a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
b=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
c=cccccccccccccccccccccccccccccccccccccccc
export START=1700000000 CLOCK="$work/clock"
export GH_REPO=owner/repo GH_BRANCH=develop

# The clock moves only when the script sleeps. Every time below is in seconds after START (negative: before it).
now() { cat "$CLOCK"; }
date() { if [ "$*" = +%s ]; then echo $((START + $(now))); else command date "$@"; fi; }
sleep() { echo $(($(now) + $1)) > "$CLOCK"; }
iso() { command date -u -d "@$((START + $1))" +%Y-%m-%dT%H:%M:%SZ; }

# The fake gh answers from these variables, as of the current time of the clock:
#   PUSHES     "<second>:<commit>:<run id>" of each push to the branch, in order; a run id of 0 is a push with no run.
#   PENDING    "<second>|<event>|<subject>" of each run that enters the production queue behind this one, one per line.
#   HISTORY    "<run id>:<second the run ended>:<result of its deploy job>:<second that job ended>" of the earlier runs.
#   FAIL       the reads that fail: tip, history, jobs, pending. GARBLED: the reads that answer something else.
#   FLAKY      how many of the first history reads fail before they answer.
gh() {
  local kind='' at sha id event subject tip='' line result ended
  case "$2" in
    repos/owner/repo/git/ref/heads/develop) kind=tip ;;
    repos/owner/repo/actions/workflows/deploy.yml/runs\?head_sha=*) kind=newer ;;
    repos/owner/repo/actions/workflows/deploy.yml/runs\?status=pending*) kind=pending ;;
    repos/owner/repo/actions/workflows/deploy.yml/runs\?branch=develop*) kind=history ;;
    repos/owner/repo/actions/runs/*/jobs\?filter=*) kind=jobs ;;
    *) echo "unexpected call: $2" >&2; return 1 ;;
  esac
  echo "$kind" >> "$CLOCK.calls"
  [[ " ${FAIL:-} " != *" $kind "* ]] || return 1
  [ "$kind" != history ] || [ "$(grep -c '^history' "$CLOCK.calls")" -gt "${FLAKY:-0}" ] || return 1
  [[ " ${GARBLED:-} " != *" $kind "* ]] || { echo '{"message":"unavailable"}'; return 0; }
  case "$kind" in
    tip)
      for line in $PUSHES; do
        IFS=: read -r at sha id <<< "$line"
        [ "$at" -gt "$(now)" ] || tip="$sha"
      done
      jq -n --arg sha "$tip" '{object: {sha: $sha}}'
      ;;
    newer)
      for line in $PUSHES; do
        IFS=: read -r at sha id <<< "$line"
        if [ "$at" -le "$(now)" ] && [ "$id" != 0 ] && [[ "$2" = *"head_sha=$sha&"* ]]; then jq -n --argjson id "$id" '{id: $id}'; fi
      done | jq -s '{workflow_runs: .}'
      ;;
    pending)
      while IFS='|' read -r at event subject; do
        if [ -n "$at" ] && [ "$at" -le "$(now)" ]; then
          jq -n --arg event "$event" --arg message "$subject"$'\n\nbody' '{id: 90, status: "pending", event: $event, head_commit: {message: $message}}'
        fi
      done <<< "${PENDING:-}" | jq -s '{workflow_runs: .}'
      ;;
    history)
      for line in ${HISTORY:-}; do
        IFS=: read -r id ended result at <<< "$line"
        jq -n --argjson id "$id" --arg at "$(iso "$ended")" '{id: $id, status: "completed", updated_at: $at}'
      done | jq -s --argjson run "$CURRENT_RUN_ID" '{workflow_runs: (. + [{id: 91, status: "pending", updated_at: "2033-01-01T00:00:00Z"},
        {id: $run, status: "in_progress", updated_at: "2033-01-01T00:00:00Z"}])}'
      ;;
    jobs)
      for line in ${HISTORY:-}; do
        IFS=: read -r id ended result at <<< "$line"
        [[ "$2" != */runs/"$id"/jobs* ]] ||
          jq -n --arg result "$result" --arg at "$(iso "$at")" '{jobs: [{name: "gate", conclusion: "success", completed_at: $at}, {name: "deploy", conclusion: $result, completed_at: $at}]}'
      done
      ;;
  esac
}
export -f gh date sleep now iso

# start <commit> <run id> [event] [subject]: one run of the gate, from the current time of the clock. Sets $published
# (true or false), $at (the time it ended) and $log.
start() {
  log=$(env -u GITHUB_OUTPUT EVENT_NAME="${3:-push}" HEAD_MESSAGE="${4:-fix(web): something}" DEPLOY_MODE="${MODE:-continuous}" \
    PRODUCTION_QUEUE=true HEAD_SHA="$1" CURRENT_RUN_ID="$2" bash "$GATE_SCRIPT" 2>&1) || log="exit $?: $log"
  published=$(printf '%s\n' "$log" | sed -n 's/^publish=//p')
  at=$(now)
}

# expect <publish> <seconds> <label> [text of the log]: how the last run ended and when.
expect() {
  total=$((total + 1))
  if [ "$published" = "$1" ] && [ "$at" = "$2" ] && [[ "$log" = *"${4:-}"* ]]; then
    echo "ok   - $3"
  else
    echo "FAIL - $3: expected publish=$1 at $2 s${4:+ with '$4'}, got publish=${published:-<empty>} at $at s"
    printf '%s\n' "$log" | sed 's/^/       /'
    failures=$((failures + 1))
  fi
}

# reset: a push of commit a (run 50) at second 0, ten minutes of group, last publication four minutes ago.
reset() {
  echo 0 > "$CLOCK"
  : > "$CLOCK.calls"
  unset DEPLOY_MAX_STALE_MINUTES
  export DEPLOY_GROUP_MINUTES=10 PUSHES="0:$a:50" PENDING='' HISTORY='40:-240:success:-240' FAIL='' GARBLED='' FLAKY=0
}

# When a push waits
reset; HISTORY='40:-600:success:-600'; start "$a" 50
expect true 0 'the first push after a quiet time publishes at once'
reset; HISTORY=''; start "$a" 50
expect true 0 'with no earlier publication the push publishes at once'
reset; start "$a" 50
expect true 360 'a push inside the window waits for the rest of it, then publishes'
reset; HISTORY='41:-60:skipped:-60 40:-240:success:-240'; start "$a" 50
expect true 360 'a run that published nothing does not count as a publication'
reset; HISTORY='41:-60:failure:-60'; start "$a" 50
expect true 0 'a failed publication does not hold the next one'
reset; HISTORY='41:-30:success:-240'; start "$a" 50
expect true 360 'the window counts from the end of the deploy job, not of the run'
reset; HISTORY='41:-300:success:-300 40:-120:success:-120'; start "$a" 50
expect true 480 'the latest publication counts, also when it is a re-run of an older run'
reset; HISTORY='40:90:success:90'; start "$a" 50
expect true 600 'a publication dated ahead of this clock never waits more than the window'
reset; DEPLOY_GROUP_MINUTES=60; start "$a" 50
expect true 3360 'the longest group is 60 minutes'

# Several pushes, one publication
reset; PUSHES="0:$a:50 40:$b:51"; start "$a" 50
expect false 60 'a push that is no longer the tip stops green during the wait' 'no longer the tip'
reset; PUSHES="0:$a:50 355:$b:51"; start "$a" 50
expect false 360 'the tip is read again at the end of the wait' 'no longer the tip'
reset; PUSHES="0:$a:50 40:$b:0"; start "$a" 50
expect true 360 'a tip that has no run of its own does not drop this push'

reset
PUSHES="0:$a:50 40:$b:51 100:$c:52"
order=''
for run in "$a 50" "$b 51" "$c 52"; do
  start ${run}
  order="$order$published@$at "
done
published="$order" log='' at=all
expect 'false@60 false@120 true@360 ' all 'three pushes in a row publish once, with the last commit, when the first would have'

# What never waits
reset; PENDING='100|workflow_dispatch|fix(web): something'; start "$a" 50
expect true 120 'a manual run during the wait ends it: this commit goes live and frees the queue' 'manual run'
reset; PENDING='-5|workflow_dispatch|fix(web): something'; start "$a" 50
expect true 0 'a manual run already in the queue: no wait'
reset; PUSHES="0:$a:50 100:$b:51"; PENDING='100|workflow_dispatch|fix(web): something'; start "$a" 50
expect false 120 'a newer push and a manual run: the older push leaves'
start "$b" 51
expect true 120 'and the newer one publishes at once'
reset; PUSHES="0:$a:50 100:$b:51"; PENDING='100|push|chore: release 1.2.3'; start "$a" 50
expect false 120 'a release during the wait: the push leaves and the release follows' 'no longer the tip'
start "$b" 51 push 'chore: release 1.2.3'
expect true 120 'the release publishes at once'
reset; PUSHES="0:$a:50 100:$b:51 110:$c:0"; PENDING='100|push|chore: release 1.2.3'; start "$a" 50
expect true 120 'a release that is no longer the tip is not held either' 'release'
reset; PENDING='100|push|chore: release notes'; start "$a" 50
expect true 360 'a common push in the queue does not end the wait'
reset; start "$a" 50 workflow_dispatch ''
expect true 0 'a manual run and the alert drill never wait'
reset; MODE=release start "$a" 50 push 'chore: release 1.2.3'
expect true 0 'a release never waits in release mode'
reset; SKIP_SUPERSEDED=off start "$a" 50
expect true 0 'DEPLOY_SKIP_SUPERSEDED=off deploys each push, so nothing is grouped'

# Off, or not usable: publish at once, and only a real mistake warns
for value in '<unset>' '' 0 00; do
  reset
  if [ "$value" = '<unset>' ]; then unset DEPLOY_GROUP_MINUTES; else DEPLOY_GROUP_MINUTES="$value"; fi
  start "$a" 50
  [[ "$log" != *'::warning::'* ]] || published="$published with a warning"
  [ "$(cat "$CLOCK.calls")" = tip ] || published="$published with more calls than before"
  expect true 0 "DEPLOY_GROUP_MINUTES='$value' keeps every push publishing"
done
for value in ten 1.5 -5 ' ' 61 90 99999999999999999999; do
  reset; DEPLOY_GROUP_MINUTES="$value"; start "$a" 50
  expect true 0 "DEPLOY_GROUP_MINUTES='$value' warns and publishes" '::warning::'
done
reset; DEPLOY_GROUP_MINUTES=08; start "$a" 50
expect true 240 'a leading zero is still a decimal number'

# API errors
for read in history jobs pending tip; do
  # The last publication is read twice, 5 s apart.
  case "$read" in history | jobs) ended=5 ;; *) ended=0 ;; esac
  reset; FAIL="$read"; start "$a" 50
  expect true "$ended" "an API error ($read) warns and publishes" '::warning::'
  reset; GARBLED="$read"; start "$a" 50
  expect true "$ended" "an unexpected answer ($read) warns and publishes" '::warning::'
done
reset; PUSHES="0:$a:50 40:$b:51"; FAIL=newer; start "$a" 50
expect true 60 'an API error on the runs of the new tip warns and publishes' '::warning::'
reset; FLAKY=1; start "$a" 50
expect true 360 'a last publication that fails once is read again and the push still waits'
for read in history jobs; do
  reset; PUSHES="0:$a:50 5:$b:51"; FAIL="$read"; start "$a" 50
  expect false 10 "superseded while the last publication is read again ($read): does not publish" 'no longer the tip'
  reset; PUSHES="0:$a:50 0:$b:0"; FAIL="$read"; start "$a" 50
  expect '' 5 "not the tip, no newer run and no last publication ($read): the gate fails" '::error::'
  reset; FAIL="$read tip"; start "$a" 50
  expect '' 10 "neither the tip nor the last publication ($read) can be read: the gate fails" '::error::'
done
reset; PUSHES="0:$a:50 5:$b:51"; HISTORY='40:-1500:success:-1500'; FLAKY=2; start "$a" 50
expect true 5 'superseded while the read is tried again, a proved order and a stale site: publishes' 'DEPLOY_MAX_STALE_MINUTES'

# A push that is no longer the tip still publishes once the last publication is too old
# behind <history>: push a (run 50) starts already superseded by b (run 51), without grouping.
behind() { reset; DEPLOY_GROUP_MINUTES=0; PUSHES="0:$a:50 0:$b:51"; HISTORY="$1"; }
behind '40:-1500:success:-1500'; start "$a" 50
expect true 0 'superseded, last publication 25 minutes ago: publishes' 'DEPLOY_MAX_STALE_MINUTES'
behind '40:-300:success:-300'; start "$a" 50
expect false 0 'superseded, last publication 5 minutes ago: stops' 'no longer the tip'
behind '40:-1200:success:-1200'; start "$a" 50
expect true 0 'the default is 20 minutes: publishes at exactly that age'
behind '40:-1199:success:-1199'; start "$a" 50
expect false 0 'one second younger than the default stops'
behind '41:-60:skipped:-60 40:-1500:success:-1500'; start "$a" 50
expect true 0 'superseded runs that published nothing do not count'
behind ''; start "$a" 50
expect true 0 'superseded with no earlier publication: publishes'
behind '52:-1500:success:-1500 40:-3000:success:-3000'; start "$a" 50
expect false 0 'a newer commit already live is never replaced, however old' 'no longer the tip'
behind '40:-1500:success:-1500 52:-1800:success:-1800'; start "$a" 50
expect false 0 'also when an older run published after the newer one' 'no longer the tip'
behind '52:-1500:skipped:-1500 40:-1500:success:-1500'; start "$a" 50
expect true 0 'a newer run that published nothing does not hold this one'
for value in 0 00; do
  behind '40:-90000:success:-90000'; DEPLOY_MAX_STALE_MINUTES="$value" start "$a" 50
  [ "$(tr '\n' ' ' < "$CLOCK.calls")" = 'tip newer ' ] || published="$published with more calls than before"
  expect false 0 "DEPLOY_MAX_STALE_MINUTES='$value' stops as before" 'no longer the tip'
done
behind '40:-300:success:-300'; DEPLOY_MAX_STALE_MINUTES=05 start "$a" 50
expect true 0 'a leading zero is still a decimal number of minutes'
behind '40:-86400:success:-86400'; DEPLOY_MAX_STALE_MINUTES=1440 start "$a" 50
expect true 0 'the longest value is 1440 minutes'
for value in ten 1.5 -5 ' ' 1441 99999999999999999999; do
  behind '40:-60:success:-60'; DEPLOY_MAX_STALE_MINUTES="$value" start "$a" 50
  expect true 0 "DEPLOY_MAX_STALE_MINUTES='$value' warns and publishes" '::warning::DEPLOY_MAX_STALE_MINUTES'
done
behind '52:-60:success:-60'; DEPLOY_MAX_STALE_MINUTES=ten start "$a" 50
expect false 0 'an invalid value still never replaces a newer commit' '::warning::'
for read in history jobs; do
  behind '40:-60:success:-60'; FAIL="$read"; start "$a" 50
  expect false 5 "superseded, an API error ($read) twice warns and stops" '::warning::'
  behind '40:-60:success:-60'; GARBLED="$read"; start "$a" 50
  expect false 5 "superseded, an unexpected answer ($read) twice warns and stops" '::warning::'
done
reset; DEPLOY_GROUP_MINUTES=60; HISTORY='40:-1180:success:-1180'; PUSHES="0:$a:50 40:$b:51"; start "$a" 50
expect true 60 'superseded during the grouping wait with a stale site: publishes' 'DEPLOY_MAX_STALE_MINUTES'
reset; DEPLOY_GROUP_MINUTES=60; DEPLOY_MAX_STALE_MINUTES=0; export DEPLOY_MAX_STALE_MINUTES; HISTORY='40:-1180:success:-1180'; PUSHES="0:$a:50 40:$b:51"; start "$a" 50
expect false 60 'with 0 the grouping wait stops as before' 'no longer the tip'

echo "$((total - failures))/$total cases passed."
[ "$failures" -eq 0 ]
