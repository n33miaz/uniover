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

remove
adb install "$apks/app-device.apk"
adb install -t "$apks/app-tests.apk"
timeout 600 adb shell am instrument -w -r "$app.test/androidx.test.runner.AndroidJUnitRunner" |
  tr -d '\r' > "$report/instrumentation.txt" || echo "the instrumentation did not end by itself"

# "am instrument" succeeds even when a test fails or the app crashes, so the result comes from what it wrote.
python3 -I - "$report/instrumentation.txt" <<'PY'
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

# The APK that ships, shrunk with no exception for the tests, in a process that starts from nothing.
remove
adb install "$apks/app-release.apk"
adb shell svc wifi disable
adb shell svc data disable
for _ in $(seq 20); do
  adb shell dumpsys connectivity | grep -q 'Active default network: none' && break
  sleep 1
done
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
adb shell svc wifi enable
adb shell svc data enable
[ "$opened" = true ] || { echo "::error::the packaged page did not appear in $page_seconds s."; exit 1; }
[ -n "$(adb shell pidof "$app")" ] || { echo "::error::the app is not running."; exit 1; }
if adb logcat -d -b crash | grep -F "Process: $app"; then
  echo "::error::the app crashed while it opened."
  exit 1
fi
line="The APK that ships showed the packaged page without network in $took s."
echo "$line"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$line" >> "$GITHUB_STEP_SUMMARY"
