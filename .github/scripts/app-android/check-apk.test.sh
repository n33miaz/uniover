#!/usr/bin/env bash
# Tests for check-apk.sh. Usage: bash .github/scripts/app-android/check-apk.test.sh
set -euo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/check-apk.sh"
workflows="$(cd "$(dirname "$0")/../../workflows" && pwd)"
python=python3
"$python" -c '' 2>/dev/null || python=python
work="$(mktemp -d)"
trap 'rm -f "$work"/*.apk; rmdir "$work"' EXIT
cd "$work"

# make_apk <file> <entry>...
make_apk() {
  "$python" -c 'import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    for name in sys.argv[2:]:
        archive.writestr(name, "x")' "$@"
}

failures=0
# expect <accepted|refused> <description> <guard arguments>...
expect() {
  local want="$1" name="$2" got=accepted
  shift 2
  bash "$guard" "$@" >/dev/null 2>&1 || got=refused
  if [ "$got" = "$want" ]; then
    echo "ok - $name"
  else
    echo "not ok - $name: $got, expected $want"
    failures=$((failures + 1))
  fi
}

offline=assets/public/offline.html
make_apk offline.apk AndroidManifest.xml "$offline" assets/public/offline.js assets/public/cordova.js
expect accepted "only the offline page" offline.apk

for entry in main-ABC.js index.html sw.js ngsw.json ngsw-worker.js; do
  make_apk web.apk "$offline" "assets/public/$entry"
  expect refused "web build file $entry" web.apk
done

expect refused "above the size limit" offline.apk 10
printf 'not a zip' >broken.apk
expect refused "not an APK" broken.apk
expect refused "missing file" absent.apk

# The publish job is skipped in a pull request, so a commit that does not exist would only show after the merge.
# An action shared with the workflows that already publish has to use the same commit as they do.
# pins <workflow>...: one "<action> <commit>" line per step.
pins() { sed -n 's/^[ -]*uses: *\([^@ ]*\)@\([0-9a-f]*\).*/\1 \2/p' "$@"; }
differing="$(awk 'NR == FNR { seen[$1 " " $2] = 1; known[$1] = 1; next } known[$1] && !seen[$1 " " $2]' \
  <(pins "$workflows/deploy.yml" "$workflows/windows-installer.yml") <(pins "$workflows/app-android.yml"))"
if [ -z "$differing" ]; then
  echo "ok - shared actions use the same commit"
else
  echo "not ok - shared actions use another commit: $differing"
  failures=$((failures + 1))
fi

[ "$failures" = 0 ]
