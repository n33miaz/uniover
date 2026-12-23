#!/usr/bin/env bash
# Runs one test suite, or a slice of it, for .github/workflows/suite.yml.
# Usage: run-single-suite.sh [--check] <suite> [filter]
#
#   api-part  filter = a part of api-partitions.json, or "rest" (required)
#   web-unit  filter = a spec file or glob, as in src/app/x.spec.ts (ng test --include); empty = every unit test
#   e2e       filter = a spec file, optionally with :line (relative to apps/web), run in every project of
#             e2e-shards.json; empty = the smoke list of e2e-smoke.json. The browsers are installed here
#   agent     filter = a test file or node id (relative to apps/agent); empty = the whole Linux suite
#
# --check only validates the arguments, so a mistake fails before any setup. The filter is untrusted text: it is
# matched against a list of characters, never starts with a dash (it would be read as an option) and is always quoted.
set -euo pipefail
export LC_ALL=C

check_only=false
if [ "${1:-}" = "--check" ]; then check_only=true; shift; fi
suite="${1:?usage: run-single-suite.sh [--check] <suite> [filter]}"
filter="${2:-}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"

fail() { echo "::error::$1"; exit 1; }
# jq on Windows ends its lines with CRLF.
jqr() { jq -r "$@" | tr -d '\r'; }

# The refused text is not printed: it could carry a workflow command.
if [[ -n "$filter" && ! "$filter" =~ ^[A-Za-z0-9_./*:-]+$ ]]; then
  fail "the filter only accepts letters, digits and _ . / * : -"
fi
if [[ "$filter" == -* ]]; then fail "the filter cannot start with a dash."; fi

case "$suite" in
  api-part)
    mapfile -t parts < <(jqr '.parts[].name' "$here/api-partitions.json"; echo rest)
    known=false
    for part in "${parts[@]}"; do
      if [ "$part" = "$filter" ]; then known=true; fi
    done
    if [ "$known" = false ]; then fail "api-part needs one of these parts as the filter: ${parts[*]}"; fi
    ;;
  web-unit | e2e | agent) ;;
  *) fail "unknown suite: use api-part, web-unit, e2e or agent." ;;
esac
if [ "$check_only" = true ]; then exit 0; fi

case "$suite" in
  api-part)
    # "rest" runs on the solution already built, after checking that the parts add up to the whole suite.
    if [ "$filter" = "rest" ]; then
      (cd "$root/apps/api" && dotnet build UniOver.slnx -warnaserror)
      bash "$here/check-api-parts.sh"
    fi
    bash "$here/run-api-tests.sh" "$filter"
    ;;
  web-unit)
    cd "$root/apps/web"
    args=()
    if [ -n "$filter" ]; then args=(-- --include "$filter"); fi
    npm run test:ci "${args[@]}"
    ;;
  e2e)
    cd "$root/apps/web"
    if [ -n "$filter" ]; then
      specs=("$filter")
      mapfile -t targets < <(jqr '.[] | "\(.project) \(.browser)"' "$here/e2e-shards.json")
    else
      mapfile -t specs < <(jqr '.specs[]' "$here/e2e-smoke.json")
      mapfile -t targets < <(jqr '"\(.project) \(.browser)"' "$here/e2e-smoke.json")
    fi
    # Without a spec or a project Playwright would run everything.
    if [ "${#specs[@]}" -eq 0 ] || [ "${#targets[@]}" -eq 0 ]; then fail "no spec or project to run."; fi
    projects=()
    for target in "${targets[@]}"; do
      bash "$here/install-playwright-browser.sh" "${target#* }"
      projects+=("--project=${target%% *}")
    done
    npx playwright test "${projects[@]}" "${specs[@]}"
    ;;
  agent)
    # The tests that only make sense on Windows are listed once, in the agent job of ci.yml.
    mapfile -t skipped < <(grep -oE -- '--(ignore|deselect)=[^[:space:]]+' "$root/.github/workflows/ci.yml")
    if [ "${#skipped[@]}" -eq 0 ]; then fail "the list of Windows-only tests was not found in ci.yml."; fi
    cd "$root/apps/agent"
    args=()
    if [ -n "$filter" ]; then args=("$filter"); fi
    uv run pytest --no-cov -p no:cacheprovider --durations=15 "${skipped[@]}" "${args[@]}"
    ;;
esac
