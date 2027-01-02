#!/usr/bin/env bash
# The image download of run-api-tests.sh, with stand-ins for docker, dotnet and sleep on a copy of the scripts and of
# the real fixture. Usage: bash .github/scripts/pull-test-images.test.sh
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fixture=apps/api/tests/UniOver.IntegrationTests/Infrastructure/PostgresFixture.cs
project=apps/api/tests/UniOver.IntegrationTests
ryuk="testcontainers/ryuk:9.9.9@sha256:$(printf 'a%.0s' {1..64})"
work=$(mktemp -d)
# PATH takes the Unix form of the folder.
bin="$work/bin"
# Git Bash on Windows: jq and the script must read the same path.
command -v cygpath > /dev/null && work=$(cygpath -m "$work")
failures=0
mkdir -p "$bin"

# DOCKER_PLAN has one word per pull: ok or fail (the last word repeats). PRESENT lists the images already there.
cat > "$bin/docker" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  info) [ "${DAEMON:-up}" = up ] ;;
  image) grep -qxF -- "$3" <<< "${PRESENT:-}" ;;
  pull)
    echo "$2" >> "$STATE/pulls"
    read -ra plan <<< "${DOCKER_PLAN:-ok}"
    n=$(wc -l < "$STATE/pulls")
    [ "$n" -le "${#plan[@]}" ] || n=${#plan[@]}
    [ "${plan[$((n - 1))]}" = ok ] || { echo "502 Bad Gateway" >&2; exit 1; } ;;
esac
EOF
# restore leaves what the real one leaves: the assets file with the resolved version and the package folders, among
# them a fallback folder without the package that sorts first (Visual Studio adds one on Windows).
cat > "$bin/dotnet" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$STATE/dotnet"
if [ "$1" = restore ]; then
  mkdir -p "$STATE/repo/apps/api/tests/UniOver.IntegrationTests/obj"
  printf '{"packageFolders":{"%s/nuget/":{},"%s/fallback":{}},"libraries":{"Testcontainers/9.9.9":{"path":"testcontainers/9.9.9"}}}' \
    "$STATE" "$STATE" > "$STATE/repo/apps/api/tests/UniOver.IntegrationTests/obj/project.assets.json"
fi
EOF
printf '#!/usr/bin/env bash\necho "$1" >> "$STATE/sleeps"\n' > "$bin/sleep"
chmod +x "$bin/"*

# prepare <case>: a copy of what the script reads, in $STATE/repo.
prepare() {
  export STATE="$work/$1"
  mkdir -p "$STATE/repo/.github/scripts" "$STATE/repo/$(dirname "$fixture")" "$STATE/nuget/testcontainers/9.9.9/lib/net10.0"
  cp "$here"/*.sh "$here/api-partitions.json" "$STATE/repo/.github/scripts/"
  cp "$here/../../$fixture" "$STATE/repo/$fixture"
  # A .NET assembly keeps its string literals in UTF-16.
  printf '%s' "$ryuk" | sed 's/./&\x00/g' > "$STATE/nuget/testcontainers/9.9.9/lib/net10.0/Testcontainers.dll"
  : > "$STATE/pulls"
  : > "$STATE/sleeps"
  : > "$STATE/dotnet"
}

# run [VAR=value ...]: runs the part "tv" and sets $status and $output.
run() {
  output=$(env -u UNIOVER_TEST_POSTGRES PATH="$bin:$PATH" "$@" bash "$STATE/repo/.github/scripts/run-api-tests.sh" tv 2>&1)
  status=$?
}

check() {
  if eval "$2"; then
    echo "ok: $1"
  else
    echo "FAIL: $1"
    printf '%s\n' "$output"
    failures=1
  fi
}

pulls() { wc -l < "$STATE/pulls" | tr -d ' '; }
tested() { grep -q '^test ' "$STATE/dotnet"; }

prepare retry
run DOCKER_PLAN="fail fail ok"
check "two failures and then success run the tests" '[ "$status" -eq 0 ] && tested'
check "the first image is tried three times, the second once" '[ "$(pulls)" = 4 ]'
check "the pause grows" '[ "$(tr "\n" " " < "$STATE/sleeps")" = "5 10 " ]'
check "the fixture image is asked for" 'grep -qx "postgres:18" "$STATE/pulls"'
check "the Ryuk image is asked for by digest" 'grep -qxF "$ryuk" "$STATE/pulls"'

prepare down
run DOCKER_PLAN="fail"
check "every attempt failing stops before the tests" '[ "$status" -ne 0 ] && ! tested'
check "five attempts by default" '[ "$(pulls)" = 5 ] && [ "$(tr "\n" " " < "$STATE/sleeps")" = "5 10 20 40 " ]'
check "the error names the image and the registry" 'grep -q "^::error::.*postgres:18.*docker\.io" <<< "$output"'

prepare present
run PRESENT="$(printf 'postgres:18\n%s' "$ryuk")"
check "images already there are not downloaded" '[ "$status" -eq 0 ] && tested && [ "$(pulls)" = 0 ]'

prepare no_cli
run DOCKER_BIN="$work/missing"
check "without the docker command the tests run as before" '[ "$status" -eq 0 ] && tested && [ "$(pulls)" = 0 ]'
check "without docker nothing is restored first" '! grep -q "^restore " "$STATE/dotnet"'

prepare no_daemon
run DAEMON=down
check "without a docker daemon the tests run as before" '[ "$status" -eq 0 ] && tested && [ "$(pulls)" = 0 ]'

prepare other_image
sed -i 's/PostgreSqlBuilder("postgres:18")/PostgreSqlBuilder("postgres:19")/' "$STATE/repo/$fixture"
run
check "the image follows the fixture" '[ "$status" -eq 0 ] && grep -qx "postgres:19" "$STATE/pulls"'

prepare unreadable_fixture
sed -i 's/PostgreSqlBuilder("postgres:18")/PostgreSqlBuilder(Image)/' "$STATE/repo/$fixture"
run
check "a fixture the script cannot read fails" '[ "$status" -ne 0 ] && ! tested && grep -q "^::error::" <<< "$output"'

prepare unreadable_package
printf 'nothing' > "$STATE/nuget/testcontainers/9.9.9/lib/net10.0/Testcontainers.dll"
run
check "a package without a readable Ryuk reference fails" '[ "$status" -ne 0 ] && ! tested && grep -q "^::error::.*Ryuk" <<< "$output"'

echo "scratch: $work"
exit "$failures"
