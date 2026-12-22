#!/usr/bin/env bash
# install-playwright-browser.sh with stand-ins for npx (the slow command), sudo and dpkg.
# Usage: bash .github/scripts/install-playwright-browser.test.sh
set -uo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install-playwright-browser.sh"
work=$(mktemp -d)
failures=0
mkdir "$work/bin"

# STAND_IN_PLAN has one word per attempt: ok, fail or hang. A hang leaves a grandchild behind that ignores TERM and
# writes its pid, like an apt-get that does not stop.
cat > "$work/bin/npx" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$STATE/npx.log"
n=$(wc -l < "$STATE/npx.log")
read -ra plan <<< "$STAND_IN_PLAN"
case "${plan[$((n - 1))]}" in
  ok) exit 0 ;;
  fail) exit 100 ;;
  hang) bash -c 'bash -c "trap \"\" TERM; echo \$\$ >> \"$STATE/children\"; while :; do sleep 1; done"; true' ;;
esac
EOF
printf '#!/usr/bin/env bash\n[ "$1" = -n ] && shift\nexec "$@"\n' > "$work/bin/sudo"
printf '#!/usr/bin/env bash\necho "$*" >> "$STATE/dpkg.log"\n' > "$work/bin/dpkg"
chmod +x "$work/bin/"*

# run <case> <plan>: sets $status, $output and $STATE.
run() {
  export STATE="$work/$1"
  mkdir "$STATE"
  : > "$STATE/children"
  printf 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n' > "$STATE/mirrors"
  # To a file, not $(...): a child left running would hold the pipe open and hang the test instead of failing it.
  PATH="$work/bin:$PATH" STAND_IN_PLAN="$2" APT_MIRRORS_FILE="$STATE/mirrors" \
    PLAYWRIGHT_BROWSERS_PATH="$STATE/browsers" INSTALL_ATTEMPT_SECONDS=3 INSTALL_KILL_GRACE_SECONDS=2 \
    timeout 90 bash "$script" webkit > "$STATE/output" 2>&1
  status=$?
  output=$(cat "$STATE/output")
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

calls() { wc -l < "$STATE/npx.log" | tr -d ' '; }
children_gone() {
  local pid
  [ -s "$STATE/children" ] || return 1
  while read -r pid; do
    kill -0 "$pid" 2>/dev/null && return 1
  done < "$STATE/children"
  return 0
}

run first_try "ok"
check "a good install runs once" '[ "$status" -eq 0 ] && [ "$(calls)" = 1 ]'
check "a good install keeps the mirror list" 'grep -q azure "$STATE/mirrors"'
check "the browser and its packages are asked for" 'grep -qx "playwright install --with-deps webkit" "$STATE/npx.log"'

run second_try "hang ok"
check "a stuck attempt is stopped and the second one succeeds" '[ "$status" -eq 0 ] && [ "$(calls)" = 2 ]'
check "the stop is reported with the limit" 'grep -q "::warning::.*passed the limit of 3 s" <<< "$output"'
check "no child of the stopped attempt is left running" 'children_gone'
check "dpkg is finished before the next attempt" 'grep -qx -- "--configure -a" "$STATE/dpkg.log"'
check "the next attempt leaves the Azure mirror" '! grep -q azure "$STATE/mirrors" && grep -q archive.ubuntu.com "$STATE/mirrors"'

run all_fail "fail hang fail"
check "three failed attempts end with a non-zero exit" '[ "$status" -eq 1 ] && [ "$(calls)" = 3 ]'
check "the failure has one error line" '[ "$(grep -c "^::error::" <<< "$output")" = 1 ]'
check "no child is left after the failures" 'children_gone'

# A stand-in that survived the script must not survive the test.
while read -r pid; do kill -KILL "$pid" 2>/dev/null; done < <(cat "$work"/*/children)
echo "scratch: $work"
exit "$failures"
