#!/usr/bin/env bash
# Cases of the "Ver se há versão nova" step of the gate job (.github/workflows/deploy.yml, between the deploy-version
# markers): which version a run publishes. The step lives in the workflow; the test extracts it and runs it in a
# temporary folder with a VERSION file and a copy of scripts/release-version.mjs (the project's SemVer validator).
# Usage: bash .github/scripts/deploy-version.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
workflow="$root/.github/workflows/deploy.yml"
block="$(sed -n '/# deploy-version:begin/,/# deploy-version:end/p' "$workflow" | sed 's/^          //')"
if [ -z "$block" ]; then
  echo "FAIL - the version step has no deploy-version markers"
  exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/scripts"
cp "$root/scripts/release-version.mjs" "$work/scripts/"
failures=0
total=0

# run <VERSION content> <release_commit> <mode> [image_only]: prints the GITHUB_OUTPUT lines, returns the step's exit status
run() {
  local status=0
  printf '%s' "$1" > "$work/VERSION"
  : > "$work/output"
  (cd "$work" && env IMAGE_ONLY="${4:-false}" RELEASE_COMMIT="$2" DEPLOY_MODE="$3" GITHUB_RUN_NUMBER=42 GITHUB_OUTPUT="$work/output" \
    bash -c "$block") > /dev/null 2>&1 || status=$?
  cat "$work/output"
  return "$status"
}

# publishes <description> <VERSION content> <expected version>: continuous push publishes a dev prerelease
publishes() {
  local output status=0
  total=$((total + 1))
  output="$(run "$2" false continuous)" || status=$?
  if [ "$status" = 0 ] && [ "$output" = "publish=true
version=$3
kind=continuous" ]; then
    echo "ok   - $1"
  else
    echo "FAIL - $1: exit $status, output '$output'"
    failures=$((failures + 1))
  fi
}

# refuses <description> <VERSION content> <release_commit> <mode>: the step fails and publishes nothing
refuses() {
  local output status=0
  total=$((total + 1))
  output="$(run "$2" "$3" "$4")" || status=$?
  if [ "$status" != 0 ] && [ -z "$output" ]; then
    echo "ok   - $1"
  else
    echo "FAIL - $1: exit $status, output '$output'"
    failures=$((failures + 1))
  fi
}

publishes 'continuous push publishes x.y.z-dev.<run>' '1.2.3' '1.2.3-dev.42'
publishes 'continuous push accepts VERSION with CRLF' $'1.2.3\r\n' '1.2.3-dev.42'
publishes 'continuous push accepts zero components' '0.85.0' '0.85.0-dev.42'
refuses 'continuous push refuses a leading zero' '01.2.3' false continuous
refuses 'continuous push refuses a minor with a leading zero' '1.02.3' false continuous
refuses 'continuous push refuses a prerelease base' '1.2.3-rc.1' false continuous
refuses 'continuous push refuses a v prefix' 'v1.2.3' false continuous
refuses 'continuous push refuses an empty VERSION' '' false continuous
refuses 'release mode without release_commit is a wiring error' '1.2.3' false release

total=$((total + 1))
if [ "$(run '1.2.3' true continuous true)" = 'publish=false' ]; then
  echo "ok   - a run that only builds the image publishes no version"
else
  echo "FAIL - a run that only builds the image publishes no version"
  failures=$((failures + 1))
fi

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
