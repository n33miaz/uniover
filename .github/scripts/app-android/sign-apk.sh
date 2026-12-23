#!/usr/bin/env bash
# Signs the APK again with one key, replacing the signature it came with, and writes <signed>.cert-sha256 next to it.
# Usage: sign-apk.sh <apk> <signed-apk>
# Environment:
#   KEY_SET               name of the chosen key set, or "throwaway" for a key made here and dropped at the end
#   KEYSTORE_BASE64, KEYSTORE_PASSWORD, KEY_ALIAS, KEY_PASSWORD   that key set (not read for "throwaway")
#   EXPECTED_CERT_SHA256  certificate the signed APK must have, checked everywhere but in a pull request
set -euo pipefail

apk="${1:?usage: sign-apk.sh <apk> <signed-apk>}"
signed="${2:?usage: sign-apk.sh <apk> <signed-apk>}"
keystore="${RUNNER_TEMP:?}/uniover-app.p12"
trap 'rm -f "$keystore"' EXIT

case "${KEY_SET:-}" in
  '')
    echo "::error::no complete set of signing secrets (app or TV)."
    exit 1
    ;;
  throwaway)
    KEYSTORE_PASSWORD="$(head -c 24 /dev/urandom | base64)"
    KEY_PASSWORD="$KEYSTORE_PASSWORD" KEY_ALIAS=throwaway
    export KEYSTORE_PASSWORD KEY_PASSWORD
    (umask 077 && keytool -genkeypair -keystore "$keystore" -storetype PKCS12 -storepass:env KEYSTORE_PASSWORD \
      -alias "$KEY_ALIAS" -keyalg RSA -keysize 2048 -validity 1 -dname CN=throwaway)
    ;;
  *)
    : "${KEYSTORE_BASE64:?}" "${KEYSTORE_PASSWORD:?}" "${KEY_ALIAS:?}" "${KEY_PASSWORD:?}"
    export KEYSTORE_PASSWORD KEY_PASSWORD
    (umask 077 && printf '%s' "$KEYSTORE_BASE64" | base64 -d >"$keystore")
    ;;
esac
unset KEYSTORE_BASE64
echo "Signing with the $KEY_SET key."

apksigner="$(ls "${ANDROID_HOME:?}"/build-tools/*/apksigner | sort -V | tail -1)"
zipalign="$(dirname "$apksigner")/zipalign"
"$apksigner" sign --ks "$keystore" --ks-key-alias "$KEY_ALIAS" --ks-pass env:KEYSTORE_PASSWORD \
  --key-pass env:KEY_PASSWORD --v4-signing-enabled false --out "$signed" "$apk"
"$zipalign" -c -p 4 "$signed" || { echo "::error::the signed APK is not aligned."; exit 1; }

# One certificate only: a second one would mean that the earlier signature is still there.
hex="$("$apksigner" verify --print-certs "$signed" | sed -n 's/.*certificate SHA-256 digest: *//p' | sort -u)"
[[ "$hex" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::apksigner gave no single certificate fingerprint."; exit 1; }
# The form Android asset links use: upper case, colon separated.
fingerprint="$(echo "$hex" | tr 'a-f' 'A-F' | sed 's/../&:/g; s/:$//')"
echo "Certificate SHA-256: $fingerprint"
# Phones refuse an update signed with another certificate.
if [ "${GITHUB_EVENT_NAME:-}" != pull_request ] && [ "$fingerprint" != "${EXPECTED_CERT_SHA256:-}" ]; then
  echo "::error::the certificate is not the published one (${EXPECTED_CERT_SHA256:-no value given})."
  exit 1
fi
echo "$fingerprint" >"$signed.cert-sha256"
