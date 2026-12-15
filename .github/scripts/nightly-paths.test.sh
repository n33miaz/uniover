#!/usr/bin/env bash
# The nightly run owns the launcher tests and the image scan. On a pull request it starts only when a path in its
# `paths:` list changes, so every file the launcher tests read from outside apps/tv-launcher must be listed there.
# Usage: bash .github/scripts/nightly-paths.test.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
workflow="$root/.github/workflows/nightly.yml"
launcher_test="$root/apps/tv-launcher/app/src/test/kotlin/br/uniover/launcher/ui/AppTileTest.kt"
failures=0

# The web file the launcher test compares against, as a repository path.
source_file=$(grep -o 'File("apps/web/[^"]*")' "$launcher_test" | head -n 1 | sed 's/^File("//;s/")$//')
if [ -z "$source_file" ] || [ ! -f "$root/$source_file" ]; then
  echo "FAIL: the file read by AppTileTest ($source_file) does not exist"
  exit 1
fi

# Lines of the pull_request paths block of the workflow.
paths=$(awk '/^  pull_request:/{f=1} f&&/^    paths:/{p=1;next} p&&/^      - /{gsub(/^      - "|"$/,"");print;next} p{exit}' "$workflow")

if printf '%s\n' "$paths" | grep -Fxq "$source_file"; then
  echo "ok: nightly paths include $source_file"
else
  echo "FAIL: nightly.yml pull_request paths do not include $source_file"
  failures=1
fi

exit "$failures"
