#!/usr/bin/env bash
# Decides which languages the CodeQL workflow analyzes: in a pull request, only those of the changed files.
#
# Any doubt gives all of them: an event other than a pull request, a list of files that cannot be read, is empty or is
# shorter than the pull request says, a path that no rule below knows, and a change to the workflow or to this script.
# Files that are only text or pictures need no analysis.
#
# Input (environment):
#   EVENT_NAME     event of the run; only pull_request narrows the list.
#   BASE_SHA       base commit of the pull request; must be in the local clone, with its history.
#   HEAD_SHA       head commit of the pull request; the same.
#   CHANGED_FILES  number of files the pull request changes, as the event gives it.
#   GITHUB_OUTPUT  receives languages=<JSON list, [] when there is nothing to analyze>.
set -euo pipefail

languages=(csharp java-kotlin javascript-typescript python actions)
output="${GITHUB_OUTPUT:-/dev/stdout}"

# decide <reason> <language>...
decide() {
  echo "$1"
  shift
  echo "languages=$(jq -cn '$ARGS.positional' --args "$@")" >> "$output"
  exit 0
}

if [ "${EVENT_NAME:-}" != pull_request ]; then
  decide "Event '${EVENT_NAME:-}': all languages." "${languages[@]}"
fi
# Without renames, a file that moves from one language to another is listed in both.
if ! files=$(git -c core.quotepath=false diff --no-renames --name-only "${BASE_SHA:-}...${HEAD_SHA:-}") || [ -z "$files" ]; then
  decide "::warning::the changed files could not be listed: all languages." "${languages[@]}"
fi
count=$(wc -l <<< "$files")
if [[ ! "${CHANGED_FILES:-}" =~ ^[0-9]+$ ]] || [ "$count" -lt "$CHANGED_FILES" ]; then
  decide "::warning::${count} files listed, '${CHANGED_FILES:-}' in the pull request: all languages." "${languages[@]}"
fi

picked=" "
while IFS= read -r path; do
  # The first pattern that matches decides; `*` also matches `/`.
  case "$path" in
    .github/workflows/codeql.yml | .github/scripts/codeql-languages.sh | .github/actions/*)
      decide "${path}: all languages." "${languages[@]}" ;;
    *.md | *.svg | *.png | *.PNG | *.webp | *.ico | LICENSE | */LICENSE | */NOTICE) ;;
    .github/workflows/*.yml) picked+="actions " ;;
    # `npm ci` and `cap sync` prepare the Android build of the mobile app from these files.
    apps/mobile/*.json | apps/mobile/capacitor.config.js) picked+="java-kotlin javascript-typescript " ;;
    *.cs | *.csproj | *.props | *.slnx | apps/api/*.json | apps/api/*.editorconfig) picked+="csharp " ;;
    *.java | *.kt | *.kts | *.gradle) picked+="java-kotlin " ;;
    apps/tv-launcher/*.xml | apps/tv-launcher/*.properties | apps/tv-launcher/*.pro) picked+="java-kotlin " ;;
    apps/mobile/android/*.xml | apps/mobile/android/*.properties | apps/mobile/android/*.pro) picked+="java-kotlin " ;;
    *.ts | *.js | *.mjs | *.html | *.css | apps/web/*.json) picked+="javascript-typescript " ;;
    *.py | *.pyi | apps/agent/*.json | apps/agent/pyproject.toml | apps/agent/uv.lock) picked+="python " ;;
    # Schemas and examples hold no code: the files generated from them count for their own language.
    contracts/*.json) ;;
    *) decide "${path}: no rule knows this path, all languages." "${languages[@]}" ;;
  esac
done <<< "$files"

needed=()
for language in "${languages[@]}"; do
  [[ "$picked" != *" $language "* ]] || needed+=("$language")
done
decide "${count} changed files: ${needed[*]:-nothing to analyze}." "${needed[@]}"
