#!/usr/bin/env bash
# Installs one Playwright browser and its system packages, with a time limit for each attempt. A slow Ubuntu mirror
# can trickle for longer than the job limit, and apt has no minimum-speed option (Acquire::http::Timeout only ends a
# connection that goes silent), so the limit is applied from outside. From the second attempt on, apt skips the Azure
# mirror of the GitHub runner and uses the next one of its mirror list. Packages already downloaded stay in the apt
# cache, so a new attempt does not start from zero. Test: .github/scripts/install-playwright-browser.test.sh
# Usage (from the directory of the Playwright project): bash install-playwright-browser.sh <browser>
set -uo pipefail

browser="${1:?usage: install-playwright-browser.sh <browser>}"
attempts="${INSTALL_ATTEMPTS:-3}"
# A normal install takes 14 to 50 s on the runner.
limit="${INSTALL_ATTEMPT_SECONDS:-150}"
grace="${INSTALL_KILL_GRACE_SECONDS:-10}"
mirrors="${APT_MIRRORS_FILE:-/etc/apt/apt-mirrors.txt}"

# The process and everything below it, read from /proc. The list is taken while the parents are alive: apt-get runs
# under sudo, as root and possibly in another session, so neither a plain kill nor a process group reaches it.
process_tree() {
  local -A children=()
  local stat line pid rest queue=("$@")
  for stat in /proc/[0-9]*/stat; do
    { IFS= read -r line < "$stat"; } 2>/dev/null || continue
    pid=${line%% *}
    rest=${line##*) }
    read -r _ rest _ <<< "$rest"
    children[$rest]+=" $pid"
  done
  while [ "${#queue[@]}" -gt 0 ]; do
    pid=${queue[0]}
    queue=("${queue[@]:1}")
    echo "$pid"
    for rest in ${children[$pid]:-}; do queue+=("$rest"); done
  done
}

any_alive() {
  local pid
  for pid in "$@"; do
    [ -e "/proc/$pid" ] && ! grep -q ') Z ' "/proc/$pid/stat" 2>/dev/null && return 0
  done
  return 1
}

stop_tree() {
  local pids waited=0
  mapfile -t pids < <(process_tree "$1")
  sudo -n kill -TERM "${pids[@]}" 2>/dev/null
  while [ "$waited" -lt "$grace" ] && any_alive "${pids[@]}"; do
    sleep 1
    waited=$((waited + 1))
  done
  mapfile -t pids < <(process_tree "${pids[@]}" | sort -u)
  sudo -n kill -KILL "${pids[@]}" 2>/dev/null
}

run_attempt() {
  local pid deadline
  npx playwright install --with-deps "$browser" &
  pid=$!
  deadline=$((SECONDS + limit))
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      stop_tree "$pid"
      wait "$pid" 2>/dev/null
      return 124
    fi
    sleep 1
  done
  wait "$pid"
}

# What a stopped attempt leaves behind. The apt and dpkg locks end with their processes; a dpkg stopped halfway must
# finish its configuration before apt runs again, and Playwright keeps a lock directory in its browser cache.
clean_up() {
  sudo -n timeout -k 10 60 dpkg --configure -a ||
    echo "::warning::dpkg --configure -a failed; the next attempt may fail for the same reason."
  rmdir "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}/__dirlock" 2>/dev/null || true
}

leave_slow_mirror() {
  [ -f "$mirrors" ] && grep -q 'azure\.archive\.ubuntu\.com' "$mirrors" || return 0
  # Only when another Ubuntu mirror remains in the list.
  grep -v 'azure\.archive\.ubuntu\.com' "$mirrors" | grep -q 'ubuntu\.com' || return 0
  echo "Removing azure.archive.ubuntu.com from $mirrors for the next attempts."
  sudo -n sed -i '/azure\.archive\.ubuntu\.com/d' "$mirrors"
}

for ((attempt = 1; attempt <= attempts; attempt++)); do
  echo "Playwright $browser install: attempt $attempt of $attempts, limit ${limit} s."
  run_attempt
  status=$?
  [ "$status" -eq 0 ] && exit 0
  if [ "$status" -eq 124 ]; then
    reason="passed the limit of ${limit} s and was stopped"
  else
    reason="exited with code $status"
  fi
  echo "::warning::Playwright $browser install, attempt $attempt of $attempts, $reason."
  [ "$attempt" -lt "$attempts" ] || break
  clean_up
  leave_slow_mirror
done

echo "::error::Playwright $browser install failed after $attempts attempts (last one $reason). Look at the package mirror in the log above, then run the job again."
exit 1
