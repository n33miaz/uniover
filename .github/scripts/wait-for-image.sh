#!/usr/bin/env bash
# Waits for the image job of this run and hands over the image it pushed. Called by migrate before it touches the database,
# so a failed build changes nothing in production (deploy.yml, DEPLOY_IMAGE=registry).
#
# The job runs beside migrate, not in its `needs`: GitHub skips every job below a skipped one, and with DEPLOY_IMAGE=off the
# image job is skipped. An unreadable answer is asked again until the deadline; the deadline fails.
#
# Input (environment):
#   GH_TOKEN         token with actions: read.
#   GH_REPO, RUN_ID  repository and run (default: GITHUB_REPOSITORY, GITHUB_RUN_ID).
#   IMAGE_JOB        name of the job (default: image).
#   IMAGE_ARTIFACT   artifact with the image by digest in image.txt (default: deploy-image).
#   TIMEOUT_MINUTES  default 35, more than the image job may take. POLL_SECONDS: default 10.
#   GITHUB_OUTPUT    receives image=ghcr.io/<owner>/<repo>@sha256:<digest>.
# Test: .github/scripts/deploy-workflow.test.mjs.
set -euo pipefail

export GH_REPO="${GH_REPO:-$GITHUB_REPOSITORY}"
run="${RUN_ID:-$GITHUB_RUN_ID}"
job="${IMAGE_JOB:-image}"
deadline=$(($(date +%s) + ${TIMEOUT_MINUTES:-35} * 60))

while :; do
  state=$(gh api "repos/$GH_REPO/actions/runs/$run/jobs?filter=latest&per_page=100" |
    jq -r --arg name "$job" '[.jobs[] | select(.name == $name)] | if length == 0 then "missing" else (max_by(.id) | .conclusion // .status) end' |
    tr -d '\r') || state=unreadable
  case "$state" in
    success) break ;;
    failure | cancelled | timed_out | skipped | neutral | action_required | stale | startup_failure)
      echo "::error::the image job ended with ${state}: nothing was migrated or deployed."
      exit 1
      ;;
  esac
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::the image job did not end in time (last state: ${state}): nothing was migrated or deployed."
    exit 1
  fi
  sleep "${POLL_SECONDS:-10}"
done

folder=$(mktemp -d)
gh run download "$run" --name "${IMAGE_ARTIFACT:-deploy-image}" --dir "$folder"
image=$(tr -d '\r\n' < "$folder/image.txt")
if [[ ! "$image" =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]]; then
  echo "::error::the image job gave no image by digest: nothing was migrated or deployed."
  exit 1
fi
echo "Image ready: $image"
echo "image=$image" >> "${GITHUB_OUTPUT:-/dev/stdout}"
