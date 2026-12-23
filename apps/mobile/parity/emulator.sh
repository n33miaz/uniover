#!/usr/bin/env bash
# Installs the APK on the running emulator and compares it with the site. Parameters come from the environment.
set -euo pipefail
cd "$(dirname "$0")"

adb install -r "${APK:?set APK to the path of the app}"

# A width of 1080 px is a whole number of CSS pixels at this density (360), the only kind the browser can copy.
adb shell wm density "${DENSITY:-480}"

# The site uses the system font. The browser must draw with the emulator's own, or every text would have another width.
fonts="$HOME/.local/share/fonts/android"
mkdir -p "$fonts" "$HOME/.config/fontconfig"
adb pull /system/fonts/Roboto-Regular.ttf "$fonts/"
cat >"$HOME/.config/fontconfig/fonts.conf" <<'EOF'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <alias binding="same"><family>system-ui</family><prefer><family>Roboto</family></prefer></alias>
  <alias binding="same"><family>sans-serif</family><prefer><family>Roboto</family></prefer></alias>
</fontconfig>
EOF
fc-cache -f "$fonts"
echo "system-ui is $(fc-match system-ui)"

args=(
  --retries "${RETRIES:-1}"
  --box-tolerance "${BOX_TOLERANCE:-2}"
  --screenshot-threshold "${SCREENSHOT_THRESHOLD:-0.2}"
)
if [ -n "${BASE:-}" ]; then args+=(--base "$BASE"); fi
if [ "${SABOTAGE:-false}" = true ]; then args+=(--sabotage); fi
node run.mjs "${args[@]}"
