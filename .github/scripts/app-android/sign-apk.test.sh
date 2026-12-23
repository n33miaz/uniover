#!/usr/bin/env bash
# Tests for sign-apk.sh, with stand-ins for the Android tools, and for the split between the jobs of app-android.yml.
# Usage: bash .github/scripts/app-android/sign-apk.test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
workflow="$(cd "$here/../../workflows" && pwd)/app-android.yml"
work="$(mktemp -d)"
cd "${work:?}"
tools=sdk/build-tools/36.0.0
clean_up() {
  cd "${work:?}" || return
  rm -f in.apk out.apk out.apk.cert-sha256 private.mode output.txt changed.yml log uniover-app.p12
  rm -f sdk/build-tools/36.0.0/apksigner sdk/build-tools/36.0.0/zipalign bin/keytool
  rmdir sdk/build-tools/36.0.0 sdk/build-tools sdk bin
  cd / && rmdir "$work"
}
trap clean_up EXIT
mkdir -p "$tools" bin

failures=0
# report <description> <command>...: the command has to succeed.
report() {
  local name="$1"
  shift
  if "$@"; then
    echo "ok - $name"
  else
    echo "not ok - $name"
    failures=$((failures + 1))
  fi
}
not() { ! "$@"; }

# The stand-ins log their arguments, the mode and the content of the key file, and the passwords they can read.
cat >"$tools/apksigner" <<'TOOL'
#!/usr/bin/env bash
echo "apksigner $*" >>"$LOG"
if [ "$1" = verify ]; then
  printf 'Signer #1 certificate SHA-256 digest: %s\n' $CERTS
  exit
fi
echo "key $(stat -c %a "$RUNNER_TEMP/uniover-app.p12") $(cat "$RUNNER_TEMP/uniover-app.p12")" >>"$LOG"
echo "read $KEYSTORE_PASSWORD $KEY_PASSWORD base64=${KEYSTORE_BASE64:-}" >>"$LOG"
[ -z "${SIGN_FAILS:-}" ] || exit 1
while [ "$1" != --out ]; do shift; done
cp "$3" "$2"
TOOL
cat >"$tools/zipalign" <<'TOOL'
#!/usr/bin/env bash
echo "zipalign $*" >>"$LOG"
exit "${ZIPALIGN_CODE:-0}"
TOOL
cat >bin/keytool <<'TOOL'
#!/usr/bin/env bash
echo "keytool $*" >>"$LOG"
printf made-here >"$RUNNER_TEMP/uniover-app.p12"
TOOL
chmod +x "$tools/apksigner" "$tools/zipalign" bin/keytool

hex="$(printf 'ab%.0s' {1..32})"
other="$(printf 'cd%.0s' {1..32})"
print="$(printf 'AB:%.0s' {1..32})"
print="${print%:}"
printf apk >in.apk
(umask 077 && : >private.mode)
mode="$(stat -c %a private.mode)"

# sign <variable>...: runs the script as a push with a complete key set; the arguments override variables.
sign() {
  rm -f out.apk out.apk.cert-sha256
  : >log
  env PATH="$work/bin:$PATH" LOG="$work/log" RUNNER_TEMP="$work" ANDROID_HOME="$work/sdk" GITHUB_EVENT_NAME=push \
    KEY_SET=APP KEYSTORE_BASE64="$(printf the-key | base64)" KEYSTORE_PASSWORD=first-value KEY_ALIAS=alias \
    KEY_PASSWORD=second-value EXPECTED_CERT_SHA256="$print" CERTS="$hex" "$@" \
    bash "$here/sign-apk.sh" in.apk out.apk >output.txt 2>&1
}

report "a complete key set signs" sign
report "the key file is private and holds the key" grep -qx "key $mode the-key" log
report "the tool reads the passwords from the environment" grep -qx "read first-value second-value base64=" log
report "no password is an argument" not grep -qE '^(apksigner|keytool) .*(first-value|second-value)' log
report "the alignment is checked" grep -qx "zipalign -c -p 4 out.apk" log
report "the fingerprint is written" grep -qx "$print" out.apk.cert-sha256
report "the key file is gone" not test -e uniover-app.p12

report "a failed signature is refused" not sign SIGN_FAILS=1
report "the key file is gone after a failure" not test -e uniover-app.p12
report "another certificate is refused" not sign CERTS="$other"
report "a missing expected certificate is refused" not sign EXPECTED_CERT_SHA256=
report "two certificates are refused" not sign CERTS="$hex $other"
report "an unaligned APK is refused" not sign ZIPALIGN_CODE=1
report "no key set is refused" not sign KEY_SET=
report "the refusal names the missing secrets" grep -qF "no complete set of signing secrets (app or TV)" output.txt
report "an incomplete key set is refused" not sign KEY_ALIAS=

report "a pull request signs with a throwaway key" sign KEY_SET=throwaway GITHUB_EVENT_NAME=pull_request \
  KEYSTORE_BASE64= KEYSTORE_PASSWORD= KEY_ALIAS= KEY_PASSWORD= CERTS="$other"
report "the throwaway key is made here" grep -qE '^key [0-9]+ made-here$' log
report "a throwaway key is refused outside a pull request" not sign KEY_SET=throwaway CERTS="$other"

# job <name> <workflow>: the lines of one job, without comments.
job() { awk -v job="$1" '/^  [A-Za-z_-]+:/ { on = ($0 ~ "^  " job ":") } on && !/^ *#/' "$2"; }
# separated <workflow>: only the sign job reads secrets, and it runs no build tool and no other action.
separated() {
  local sign others
  sign="$(job sign "$1")"
  others="$(awk '/^  [A-Za-z_-]+:/ { on = ($0 ~ /^  sign:/) } !on && !/^ *#/' "$1")"
  [ -n "$(job build "$1")" ] && [ -n "$sign" ] || return 1
  if grep -qE 'secrets *(\.|\[|\))' <<<"$others"; then return 1; fi
  if grep -qwE 'npm|npx|node|gradle|gradlew|cache' <<<"$sign"; then return 1; fi
  if grep 'uses:' <<<"$sign" | grep -qvE 'uses: actions/(checkout|download-artifact|upload-artifact)@'; then return 1; fi
}
report "the jobs are separated" separated "$workflow"

# with_line <job> <line>: a copy of the workflow with one more line at the start of the steps of that job.
with_line() {
  awk -v job="$1" -v line="$2" '{ print } /^  [A-Za-z_-]+:/ { on = ($0 ~ "^  " job ":") }
    on && /^    steps:/ { print line }' "$workflow" >changed.yml
}
with_line build '      - env: { KEY: "${{ secrets.ANY }}" }'
report "a secret in the build job is refused" not separated changed.yml
with_line build "      - env: { KEY: \"\${{ secrets['ANY'] }}\" }"
report "an indexed secret in the build job is refused" not separated changed.yml
for command in 'npm ci' 'npx cap' 'gradle help' './gradlew help'; do
  with_line sign "      - run: $command"
  report "'$command' in the sign job is refused" not separated changed.yml
done
with_line sign '      - uses: other/action@0'
report "another action in the sign job is refused" not separated changed.yml

[ "$failures" = 0 ]
