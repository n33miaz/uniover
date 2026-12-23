#!/usr/bin/env bash
# The Android app opens the live site, so its APK must stay small and carry no copy of the web build.
# Usage: check-apk.sh <apk> [max-bytes]   (default limit: 12 MB)
set -euo pipefail

apk="${1:?usage: check-apk.sh <apk> [max-bytes]}"
max_bytes="${2:-12582912}"

# Fails here, not silently, when the file is missing or is not a zip.
entries="$(unzip -Z1 "$apk")"

web="$(grep -E '(^|/)(main[-.][^/]*\.js|index\.html|sw\.js|ngsw[^/]*)$' <<<"$entries" || true)"
if [ -n "$web" ]; then
  echo "::error::the APK carries files of a web build:"
  echo "$web"
  exit 1
fi

size="$(wc -c <"$apk" | tr -d '[:space:]')"
if [ "$size" -gt "$max_bytes" ]; then
  echo "::error::the APK has $size bytes, above the limit of $max_bytes."
  exit 1
fi
echo "APK size: $size bytes (limit $max_bytes), no web build inside."
