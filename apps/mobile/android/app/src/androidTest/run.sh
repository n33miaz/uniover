#!/usr/bin/env bash
# Runs the device tests on the running emulator, then opens the APK that ships without network.
#   run.sh <folder with app-release.apk, app-device.apk and app-tests.apk> <folder of the report>
set -euo pipefail

apks="${1:?folder of the APKs}"
report="${2:?folder of the report}"
app=br.uniover.app
page_seconds=60
mkdir -p "$report"

# It removes the installed app and its paired TVs, so never on somebody's phone.
if [ "$(adb shell getprop ro.kernel.qemu | tr -d '\r')$(adb shell getprop ro.boot.qemu | tr -d '\r')" = "" ]; then
  echo "::error::this runs only on an emulator."
  exit 1
fi

adb logcat -G 16M || true
adb logcat -c || true
trap 'adb logcat -d -b all > "$report/logcat.txt" || true' EXIT
# A dialog of another app that is slow to start would cover the page.
adb shell settings put global hide_error_dialogs 1

remove() {
  adb uninstall "$app.test" >/dev/null 2>&1 || true
  adb uninstall "$app" >/dev/null 2>&1 || true
}

airplane() { # on or off
  local value=1 state=true
  if [ "$1" = off ]; then value=0 state=false; fi
  if [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -ge 30 ]; then
    adb shell cmd connectivity airplane-mode "$([ "$1" = on ] && echo enable || echo disable)"
  else
    # Before Android 11 only root may tell the system that the setting changed. The emulator images allow it.
    adb root
    adb wait-for-device
    adb shell settings put global airplane_mode_on "$value"
    adb shell am broadcast -a android.intent.action.AIRPLANE_MODE --ez state "$state"
  fi
}

wait_network() { # up or none, then the error
  local found
  for _ in $(seq 60); do
    adb shell dumpsys connectivity > "$report/connectivity.txt"
    found=up
    grep -q 'Active default network: none' "$report/connectivity.txt" && found=none
    [ "$found" = "$1" ] && return
    sleep 1
  done
  echo "::error::$2"
  head -40 "$report/connectivity.txt"
  exit 1
}

instrument() { # the options of the runner, then the file of the result
  local result="${!#}"
  timeout 600 adb shell am instrument -w -r "${@:1:$#-1}" "$app.test/androidx.test.runner.AndroidJUnitRunner" |
    tr -d '\r' > "$report/$result" || echo "the instrumentation did not end by itself"
}

# "am instrument" succeeds even when a test fails or the app crashes, so the result comes from what it wrote.
check() { # the file of the result
  python3 -I - "$report/$1" <<'PY'
import os, sys

text = open(sys.argv[1], encoding='utf-8', errors='replace').read()
status, key, passed, failed, skipped, expected = {}, None, 0, [], 0, 0
for line in text.splitlines():
    if line.startswith('INSTRUMENTATION_STATUS: '):
        key, _, value = line[len('INSTRUMENTATION_STATUS: '):].partition('=')
        status[key] = value
    elif line.startswith('INSTRUMENTATION_STATUS_CODE: '):
        code = int(line.split(': ')[1])
        name = f"{status.get('class')}::{status.get('test')}"
        expected = int(status.get('numtests', expected))
        if code == 0:
            passed += 1
            print(f'ok      {name}')
        elif code in (-3, -4):
            skipped += 1
            print(f'skipped {name}')
        elif code < 0:
            failed.append(name)
            print(f"FAILED  {name}\n{status.get('stack', '')}")
        status, key = {}, None
    elif line.startswith('INSTRUMENTATION_'):
        key = None
    elif key:
        status[key] += '\n' + line
finished = 'INSTRUMENTATION_CODE: -1' in text
line = f'Device tests: {passed + len(failed)} ran, {len(failed)} failed, {skipped} skipped.'
print(line)
if 'GITHUB_STEP_SUMMARY' in os.environ:
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
        summary.write(line + '\n' + ''.join(f'- failed: `{name}`\n' for name in failed))
if failed:
    sys.exit(f'::error::{len(failed)} device tests failed.')
if not finished or passed == 0 or passed + skipped != expected:
    print(text[-4000:])
    sys.exit(f'::error::the run did not end: {passed} of {expected} tests.')
PY
}

open_app() { # as the icon of the app does
  adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n "$app/.MainActivity" |
    grep -E 'Status|LaunchState'
}

# An update ends the process. Android then starts another one without a page, because the timers of the app hear of the update.
wait_update() { # the process that had the page
  local now
  for _ in $(seq 60); do
    now="$(adb shell pidof "$app" || true)"
    [ -n "$now" ] && [ "$now" != "$1" ] && return
    sleep 0.5
  done
  echo "::error::the update did not end the app, or the app did not hear of it."
  return 1
}

# No test needs a network: the TVs are on loopback, and the first opening is the one without internet.
# A booted emulator may not have connected yet. It has no network then, but one comes up seconds later, even with
# airplane mode already asked. So the network has to be there before it is taken away.
airplane off
wait_network up "the emulator did not connect to a network in time, so taking it away proves nothing."
airplane on
wait_network none "the emulator still has a network with airplane mode on."

remove
adb install "$apks/app-device.apk"
adb install -t "$apks/app-tests.apk"
# A failure waits for the end, so one run tells about the tests, the update and the APK that ships.
tests=passed
update=br.uniover.app.tv.androidtv.AppUpdateDeviceTest
instrument -e notClass "$update" instrumentation.txt
check instrumentation.txt || tests=failed

for n in $(seq 12); do echo "TRY round $n"
# The app installed over itself with the remote open, on the screen and then behind another app, as behind the installer.
# Android ends the process, so each side is a process of its own, and the opening is the one of the icon.
page="$(dirname "$0")/remote-page.mjs"
start=$SECONDS
instrument -e class "$update#pairsTheTv" before-update.txt
check before-update.txt || tests=failed
open_app
node "$page" /tv/ || tests=failed
for place in "on the screen" "in the background"; do
  if [ "$place" = "in the background" ]; then
    adb shell input keyevent KEYCODE_HOME
    sleep 1
  fi
  before="$(adb shell pidof "$app" || true)"
  adb install -r "$apks/app-device.apk"
  wait_update "$before" || tests=failed
  open_app
  found="$(node "$page" || true)"
  echo "Updated $place, the app opened ${found:-nothing}."
  [ "$found" = /tv/ ] || { echo "::error::updated $place, the app did not return to the remote."; tests=failed; }
done
instrument -e class "$update#theTvTakesAKey" after-update.txt
check after-update.txt || tests=failed
echo "The update took $((SECONDS - start)) s."

done
# The APK that ships, shrunk with no exception for the tests, in a process that starts from nothing.
remove
adb install "$apks/app-release.apk"
adb logcat -b crash -c || true
start=$SECONDS
adb shell am start -W -n "$app/.MainActivity"
opened=false
while [ $((SECONDS - start)) -lt "$page_seconds" ]; do
  adb shell uiautomator dump /sdcard/window.xml >/dev/null 2>&1 || true
  if adb shell cat /sdcard/window.xml 2>/dev/null | grep -q 'com o UniOver'; then
    opened=true
    break
  fi
  sleep 1
done
took=$((SECONDS - start))
adb shell cat /sdcard/window.xml > "$report/window.xml" 2>/dev/null || true
adb exec-out screencap -p > "$report/screen.png" || true
airplane off
[ "$opened" = true ] || { echo "::error::the packaged page did not appear in $page_seconds s."; exit 1; }
[ -n "$(adb shell pidof "$app")" ] || { echo "::error::the app is not running."; exit 1; }
if adb logcat -d -b crash | grep -F "Process: $app"; then
  echo "::error::the app crashed while it opened."
  exit 1
fi
line="The APK that ships showed the packaged page without network in $took s."
echo "$line"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$line" >> "$GITHUB_STEP_SUMMARY"
[ "$tests" = passed ]
