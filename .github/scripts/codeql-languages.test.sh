#!/usr/bin/env bash
# Cases of codeql-languages.sh: which languages the CodeQL workflow analyzes for a change.
# Uses a throwaway git repository: every case is a commit on top of the same base.
# Usage: bash .github/scripts/codeql-languages.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/codeql-languages.sh"
all='["csharp","java-kotlin","javascript-typescript","python","actions"]'
failures=0
total=0

work="$(mktemp -d)"
# Only the folder mktemp just created (never an empty or outside path).
trap 'case "$work" in */tmp.?*) [ -d "$work" ] && rm -rf -- "$work" ;; esac' EXIT

repo="$work/repo"
git init -q "$repo"
commit() {
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m "$1"
}
mkdir -p "$repo/apps/agent/tools"
printf 'line %s\n' 1 2 3 4 5 6 7 8 > "$repo/apps/agent/tools/moved.py"
commit base
base=$(git -C "$repo" rev-parse HEAD)

# expect <label> <expected languages> [VAR=value...]: compares HEAD of the repository with the base.
expect() {
  local label="$1" languages="$2" status=0 got
  shift 2
  total=$((total + 1))
  : > "$work/output"
  (cd "$repo" && env EVENT_NAME=pull_request BASE_SHA="$base" HEAD_SHA="$(git rev-parse HEAD)" CHANGED_FILES=1 \
    GITHUB_OUTPUT="$work/output" "$@" bash "$script") > "$work/stdout" 2>&1 || status=$?
  got="$(cat "$work/output")"
  if [ "$status" = 0 ] && [ "$got" = "languages=$languages" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: exit $status, output '$got'"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}

# changes <path>...: a commit that adds or edits these paths, straight on the base.
changes() {
  git -C "$repo" checkout -q --detach "$base"
  local path
  for path in "$@"; do
    mkdir -p "$repo/$(dirname "$path")"
    echo changed >> "$repo/$path"
  done
  commit change
}

changes apps/web/src/app/a.ts apps/web/src/app/a.html apps/web/src/app/a.css apps/web/package-lock.json
expect 'only web' '["javascript-typescript"]'
changes apps/api/src/A.cs apps/api/src/A.csproj apps/api/Directory.Packages.props apps/api/global.json apps/api/src/.editorconfig
expect 'only API' '["csharp"]'
changes apps/agent/src/a.py apps/agent/pyproject.toml apps/agent/uv.lock
expect 'only agent' '["python"]'
changes apps/tv-launcher/app/src/main/A.kt apps/mobile/android/app/src/main/A.java apps/tv-launcher/app/src/main/AndroidManifest.xml \
  apps/tv-launcher/build.gradle.kts apps/mobile/android/gradle.properties
expect 'only Android' '["java-kotlin"]'
changes .github/workflows/deploy.yml
expect 'only a workflow' '["actions"]'
changes docs/a.md README.md adr/0001.md LICENSE apps/web/public/a.PNG .github/assets/a.svg
expect 'only documentation and pictures: nothing to analyze' '[]'

changes apps/web/src/a.ts apps/agent/src/a.py docs/a.md
expect 'two languages, in the fixed order' '["javascript-typescript","python"]'
changes apps/mobile/package-lock.json
expect 'the packages of the mobile app count for its script and for its Android build' '["java-kotlin","javascript-typescript"]'
changes contracts/agent/messages/a.schema.json apps/web/src/app/core/api/generated/schema.ts apps/api/src/Generated.cs
expect 'a contract counts for the languages of the generated files' '["csharp","javascript-typescript"]'
changes contracts/scripts/generate.mjs
expect 'the generator of the contracts is JavaScript' '["javascript-typescript"]'

changes apps/web/src/a.ts some/new/file.xyz
expect 'an unknown path gives all' "$all"
changes 'apps/web/src/with"quote.ts'
expect 'a path that git prints quoted gives all' "$all"
for own in .github/workflows/codeql.yml .github/scripts/codeql-languages.sh .github/actions/a/index.js; do
  changes "$own"
  expect "$own gives all" "$all"
done

git -C "$repo" checkout -q --detach "$base"
expect 'an empty list gives all' "$all"
changes docs/a.md
expect 'a list shorter than the pull request gives all' "$all" CHANGED_FILES=2
expect 'an unknown number of changed files gives all' "$all" CHANGED_FILES=
expect 'a base missing from the clone gives all' "$all" BASE_SHA=0123456789012345678901234567890123456789
expect 'no base gives all' "$all" BASE_SHA=

git -C "$repo" checkout -q --detach "$base"
git -C "$repo" mv apps/agent/tools/moved.py apps/agent/tools/moved.mjs
commit rename
expect 'a file renamed from one language to another counts for both' '["javascript-typescript","python"]'
git -C "$repo" checkout -q --detach "$base"
git -C "$repo" rm -q apps/agent/tools/moved.py
commit delete
expect 'a deleted file counts for its language' '["python"]'

changes docs/a.md
for event in push schedule ''; do
  expect "event '$event' gives all, whatever changed" "$all" EVENT_NAME="$event"
done

echo "$((total - failures))/$total cases passed."
[ "$failures" -eq 0 ]
