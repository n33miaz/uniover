#!/usr/bin/env bash
# Cases of ci-push-base.sh: the commit a push run of the CI compares with to choose its jobs.
# Uses a fake gh and a fake git: no call reaches the GitHub API, no repository and no file is created.
# Usage: bash .github/scripts/ci-push-base.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0
total=0

a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
b=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
c=cccccccccccccccccccccccccccccccccccccccc
head=dddddddddddddddddddddddddddddddddddddddd
unrelated=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
zero=0000000000000000000000000000000000000000

# The fake gh answers the list of completed push runs with FAKE_RUNS (empty = API error).
gh() {
  case "$2" in
    repos/owner/repo/actions/workflows/ci.yml/runs\?branch=develop\&event=push\&status=completed*)
      [ -n "${FAKE_RUNS:-}" ] || return 1
      printf '%s\n' "$FAKE_RUNS"
      ;;
    *) echo "unexpected call: $*" >&2; return 1 ;;
  esac
}
# The fake git knows one question, `merge-base --is-ancestor <commit> <head>`: the history is a, b, c, head.
git() {
  [ "$1 $2 $4" = "merge-base --is-ancestor $FAKE_HEAD" ] || return 128
  case " $FAKE_HISTORY " in *" $3 "*) return 0 ;; *) return 1 ;; esac
}
export -f gh git

runs() { # runs <id:conclusion:sha>...
  local items="" run id conclusion
  for run in "$@"; do
    IFS=: read -r id conclusion run <<< "$run"
    items="${items:+$items,}{\"id\":$id,\"conclusion\":\"$conclusion\",\"head_sha\":\"$run\"}"
  done
  printf '{"workflow_runs":[%s]}' "$items"
}

# expect <label> <expected base> <before> <runs answer>
expect() {
  local label="$1" expected="$2" before="$3" answer="$4" status=0 output got
  total=$((total + 1))
  output="$(env -u GITHUB_OUTPUT FAKE_RUNS="$answer" FAKE_HEAD="$head" FAKE_HISTORY="$a $b $c $head" GH_REPO=owner/repo \
    GH_BRANCH=develop HEAD_SHA="$head" BEFORE_SHA="$before" bash "$here/ci-push-base.sh" 2>&1)" || status=$?
  got="$(printf '%s\n' "$output" | grep '^base=' || true)"
  if [ "$status" = 0 ] && [ "$got" = "base=$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: exit $status, output '$got', expected '$expected'"
    printf '%s\n' "$output" | sed 's/^/       /'
    failures=$((failures + 1))
  fi
}

expect 'the previous push ran to the end: compares with it' "$c" "$c" "$(runs "3:success:$c" "2:success:$b")"
# A run replaced while it waited ends `cancelled` too, with no job.
expect 'a cancelled run is skipped, its commit is covered by this run' "$b" "$c" "$(runs "3:cancelled:$c" "2:success:$b")"
expect 'several cancelled runs in a row are covered' "$a" "$c" "$(runs "3:cancelled:$c" "2:cancelled:$b" "1:success:$a")"
expect 'a red run tested its commit' "$c" "$c" "$(runs "3:failure:$c" "2:success:$b")"
expect 'the newest run counts, whatever the order of the answer' "$c" "$c" "$(runs "2:success:$b" "3:success:$c")"
expect 'a commit outside the history of HEAD is skipped' "$b" "$c" "$(runs "4:success:$unrelated" "2:success:$b")"
expect 'an earlier run of the same commit is not its own base' "$b" "$c" "$(runs "4:success:$head" "2:success:$b")"
expect 'no finished run: the previous push' "$c" "$c" "$(runs)"
expect 'API error: the previous push' "$c" "$c" ''
expect 'unexpected answer: the previous push' "$c" "$c" '{"message":"nope"}'
expect 'no finished run and a new branch: empty, the callers have their own fallback' '' "$zero" "$(runs)"

echo "$((total - failures))/$total cases passed."
[ "$failures" -eq 0 ]
