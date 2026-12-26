#!/usr/bin/env bash
# Cases of plan-matrices.sh: the matrices of the nightly run and how many jobs of each run at the same time.
# Usage: bash .github/scripts/plan-matrices.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0
total=0

check() { # check <label> <expected> <actual>
  total=$((total + 1))
  if [ "$2" = "$3" ]; then
    echo "ok   - $1"
  else
    echo "FAIL - $1: expected '$2', got '$3'"
    failures=$((failures + 1))
  fi
}
limit() { env MAX_PARALLEL="$1" bash "$here/plan-matrices.sh" 2> /dev/null | sed -n 's/^max_parallel=//p'; }

check 'without the variable, 3 at a time' 3 "$(env -u MAX_PARALLEL bash "$here/plan-matrices.sh" | sed -n 's/^max_parallel=//p')"
for value in 1 6 19 20; do check "accepts $value" "$value" "$(limit "$value")"; done
for value in '' 0 21 -1 2.5 many '3; echo x'; do check "'$value' falls back to 3" 3 "$(limit "$value")"; done

output="$(MAX_PARALLEL=many bash "$here/plan-matrices.sh" 2> /dev/null)"
check 'the warning stays out of the outputs' 'max_parallel api_matrix e2e_matrix' "$(printf '%s\n' "$output" | cut -d= -f1 | tr '\n' ' ' | sed 's/ $//')"
parts=$(jq '.parts | length' "$here/api-partitions.json" | tr -d '\r')
check 'every API part is still in the matrix, plus rest' "$((parts + 1))" "$(printf '%s\n' "$output" | sed -n 's/^api_matrix=//p' | jq '.include | length' | tr -d '\r')"
# A part split by class: what its catch-all part excludes is what the -b/-c parts list, so a new class runs in the catch-all.
split='[.parts[] | select(has("classes") or has("excludeClasses"))] | group_by(.namespaces)
  | map(select(([.[].excludeClasses[]?] | sort) != ([.[].classes[]?] | sort) or ([.[] | select(has("classes") | not)] | length) != 1) | .[0].name) | join(" ")'
check 'a class left out of a split part is in exactly one of its other parts' '' "$(jq -r "$split" "$here/api-partitions.json" | tr -d '\r')"
shards=$(jq '[.[].shards] | add' "$here/e2e-shards.json" | tr -d '\r')
check 'every E2E shard is still in the matrix' "$shards" "$(printf '%s\n' "$output" | sed -n 's/^e2e_matrix=//p' | jq '.include | length' | tr -d '\r')"

echo "$((total - failures))/$total cases passed."
[ "$failures" -eq 0 ]
