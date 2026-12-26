#!/usr/bin/env bash
# Deletes the old images the Deploy pushed to the GitHub registry. It is maintenance: it only warns, and always exits 0.
#
# Kept: the newest DEPLOY_IMAGE_KEEP versions, the one of the commit in the air (/health/version), the one of this run and
# the one set in the panel of the host (DEPLOY_IMAGE_PANEL), whatever its age: without that one the deploy hook refuses
# every deploy. With the commit in the air, the image of the panel or the list unknown, nothing is deleted. A version is only deleted when all its tags are
# commits: one without a tag (the same commit built again took the tag, and the host may still run it by digest) or with
# another tag stays.
#
# Input (environment):
#   DEPLOY_IMAGE_KEEP  how many of the newest to keep, 2 to 100 (default 20; another value warns and counts as 20).
#   DEPLOY_IMAGE_PANEL  tag of the image set in the panel of the host: a full commit, 40 lower case hexadecimal characters.
#                      It changes together with that image. Empty, not valid or not in the registry: nothing is deleted.
#   GH_TOKEN           token with packages: write.
#   APP_URL            address of the service in the air.
#   OWNER_TYPE         User or Organization, the owner of the package.
#   GITHUB_REPOSITORY, GITHUB_SHA  set by Actions; the package has the name of the repository in lower case.
# Test: .github/scripts/deploy-workflow.test.mjs.
set -euo pipefail

skip() {
  echo "::warning::$1: no old image was deleted."
  exit 0
}

keep="${DEPLOY_IMAGE_KEEP:-20}"
if [[ ! "$keep" =~ ^([2-9]|[1-9][0-9]|100)$ ]]; then
  echo "::warning::DEPLOY_IMAGE_KEEP must be a whole number from 2 to 100, got '${keep}': using 20."
  keep=20
fi

panel="${DEPLOY_IMAGE_PANEL:-}"
[ -n "$panel" ] || skip "DEPLOY_IMAGE_PANEL is empty, so the image set in the panel of the host is unknown"
[[ "$panel" =~ ^[0-9a-f]{40}$ ]] || skip "DEPLOY_IMAGE_PANEL must be a full commit (40 lower case hexadecimal characters)"

owner="${GITHUB_REPOSITORY%%/*}"
name="${GITHUB_REPOSITORY#*/}"
name="${name,,}"
scope=users
[ "${OWNER_TYPE:-User}" != Organization ] || scope=orgs
versions="/$scope/$owner/packages/container/$name/versions"

live=$(curl -fsS --max-time 60 "$APP_URL/health/version" | jq -r '.commit // empty' | tr -d '\r') || live=""
[[ "$live" =~ ^[0-9a-f]{40}$ ]] || skip "the commit in the air could not be read"

all='[]'
page=1
while :; do
  batch=$(gh api "$versions?per_page=100&page=$page") || skip "the images could not be listed"
  count=$(jq -er 'if type == "array" then length else error("not a list") end' <<< "$batch") || skip "the list of images could not be read"
  [ "$count" -gt 0 ] || break
  all=$(jq -c --argjson batch "$batch" '. + $batch' <<< "$all")
  page=$((page + 1))
done

found=$(jq -r --arg panel "$panel" 'any(.[] | .metadata.container.tags // [] | .[]; . == $panel)' <<< "$all" | tr -d '\r') ||
  skip "the list of images could not be read"
[ "$found" = true ] || skip "the tag in DEPLOY_IMAGE_PANEL (${panel}) is not in the registry"

old=$(jq -r --argjson keep "$keep" --arg live "$live" --arg panel "$panel" --arg current "$GITHUB_SHA" '
  sort_by(.created_at) | reverse | .[$keep:][]
  | (.metadata.container.tags // []) as $tags
  | select(($tags | length) > 0 and all($tags[]; test("^[0-9a-f]{40}$")))
  | select(any($tags[]; . == $live or . == $current or . == $panel) | not)
  | .id' <<< "$all" | tr -d '\r') || skip "the list of images could not be read"

deleted=0
for id in $old; do
  if gh api -X DELETE "$versions/$id" > /dev/null; then
    deleted=$((deleted + 1))
  else
    echo "::warning::the image version $id could not be deleted."
  fi
done
echo "$(jq length <<< "$all") image(s) in the registry, $deleted deleted (the newest $keep, the one in the air and the one of the panel stay)."
