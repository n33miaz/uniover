#!/usr/bin/env bash
# Downloads the images the API integration tests start, with a few attempts: one bad answer of the registry would
# otherwise fail every test of the part. Called by run-api-tests.sh. Test: .github/scripts/pull-test-images.test.sh
# The names are read from their sources, so they cannot drift: Postgres from PostgresFixture.cs and Ryuk (name, tag and
# digest) from the restored Testcontainers assembly.
# Usage: bash pull-test-images.sh <integration test project> [--no-build]
set -euo pipefail

project="${1:?usage: pull-test-images.sh <integration test project> [--no-build]}"
attempts="${PULL_ATTEMPTS:-5}"
# Seconds before the second attempt; doubles after each one.
first_pause="${PULL_PAUSE_SECONDS:-5}"
docker="${DOCKER_BIN:-docker}"

# No Docker, or tests pointed at an external Postgres: no container will be started.
[ -z "${UNIOVER_TEST_POSTGRES:-}" ] || exit 0
if ! command -v "$docker" > /dev/null || ! "$docker" info > /dev/null 2>&1; then
  echo "Docker is not available: the test images are not downloaded ahead."
  exit 0
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$root/apps/api/tests/UniOver.IntegrationTests/Infrastructure/PostgresFixture.cs"
postgres=$(sed -n 's/.*PostgreSqlBuilder("\([^"]*\)").*/\1/p' "$fixture")
if [ -z "$postgres" ]; then
  echo "::error::pull-test-images: no PostgreSqlBuilder(\"<image>\") found in $fixture."
  exit 1
fi

# With --no-build the project is already restored; dotnet test would restore it anyway.
dir=$(dirname "$project")
[ "${2:-}" = "--no-build" ] || dotnet restore "$project"
assets="$dir/obj/project.assets.json"
# jq on Windows ends lines with CRLF, and the package folders come with backslashes.
package=$(jq -r '.libraries | to_entries[] | select(.key | startswith("Testcontainers/")) | .value.path' "$assets" | tr -d '\r')
# The package is in one of the folders (the others are fallbacks). The string literals of a .NET assembly are UTF-16:
# dropping the zero bytes leaves the ASCII text.
ryuk=$(jq -r '.packageFolders | keys_unsorted[]' "$assets" | tr -d '\r' | tr '\\' '/' |
  while IFS= read -r folder; do cat "${folder%/}/$package"/lib/*/Testcontainers.dll 2> /dev/null || true; done |
  tr -d '\000' | grep -aoE 'testcontainers/ryuk:[0-9A-Za-z._-]+@sha256:[0-9a-f]{64}' | sort -u || true)
if [ -z "$ryuk" ]; then
  echo "::error::pull-test-images: no Ryuk image reference found in the assembly of $package."
  exit 1
fi

pull() {
  local image="$1" pause="$first_pause" attempt host registry=docker.io
  "$docker" image inspect "$image" > /dev/null 2>&1 && return 0
  host=${image%%/*}
  if [[ "$image" == */* && "$host" == *[.:]* ]]; then registry=$host; fi
  for ((attempt = 1; attempt <= attempts; attempt++)); do
    "$docker" pull "$image" && return 0
    echo "::warning::Download of $image from $registry, attempt $attempt of $attempts, failed."
    [ "$attempt" -lt "$attempts" ] || break
    sleep "$pause"
    pause=$((pause * 2))
  done
  echo "::error::Could not download the image $image from the registry $registry after $attempts attempts."
  return 1
}

for image in "$postgres" $ryuk; do pull "$image"; done
