#!/usr/bin/env bash
# Tests for .githooks/commit-msg. Run: bash .githooks/commit-msg.test.sh
set -u

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
hook="$root/.githooks/commit-msg"
ci="$root/.github/scripts/check-commits.sh"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/commit-msg-test.XXXXXX")"
trap 'rm -f "$tmp"/msg*; rmdir "$tmp"' EXIT

failures=0
n=0

# run_case <name> <expected exit> <message content>
run_case() {
  n=$((n + 1))
  local file="$tmp/msg$n"
  printf '%b' "$3" >"$file"
  bash "$hook" "$file" >/dev/null 2>&1
  local code=$?
  if [ "$code" -eq "$2" ]; then
    echo "ok   - $1 (exit $code)"
  else
    echo "FAIL - $1 (expected $2, got $code)"
    failures=$((failures + 1))
  fi
}

# The regex must be identical to the CI one.
ci_pattern=$(grep -m1 '^pattern=' "$ci")
hook_pattern=$(grep -m1 '^pattern=' "$hook")
if [ -n "$ci_pattern" ] && [ "$ci_pattern" = "$hook_pattern" ]; then
  echo "ok   - hook pattern identical to check-commits.sh"
else
  echo "FAIL - hook pattern differs from check-commits.sh"
  failures=$((failures + 1))
fi

fifty="feat: $(printf 'a%.0s' $(seq 1 44))"
fiftyone="${fifty}a"

run_case "valid subject" 0 "feat(api): add health route\n"
run_case "valid with scope and breaking mark" 0 "fix(web)!: drop old route\n"
run_case "valid exactly 50 characters" 0 "${fifty}\n"
run_case "wrong type" 1 "feature: add health route\n"
run_case "uppercase first letter" 1 "feat: Add health route\n"
run_case "51 characters" 1 "${fiftyone}\n"
run_case "trailing period" 1 "feat: add health route.\n"
run_case "body present" 1 "feat: add health route\n\nmore details\n"
run_case "trailer present" 1 "feat: add health route\n\nCo-authored-by: A <a@b.c>\n"
run_case "git merge subject (same strictness as CI)" 1 "Merge branch 'x' into develop\n"
run_case "comment lines ignored" 0 "feat: add health route\n# Please enter the commit message\n# more comments\n"
run_case "comment lines and trailing blanks ignored" 0 "feat: add health route\n\n# comment\n\n\n"
run_case "comment first, subject after" 0 "# comment\nfix: handle empty list\n"
run_case "empty message" 1 "# only comments\n"

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all passed"
