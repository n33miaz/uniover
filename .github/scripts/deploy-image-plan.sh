#!/usr/bin/env bash
# Decides whether a Deploy run builds the image here and whether the host pulls it.
#
# Input (environment):
#   DEPLOY_IMAGE  off (default): the host builds the Dockerfile. registry: this run builds the image and the host pulls it.
#                 Any other value warns and counts as off.
#   PUBLISH       true when this run publishes (the version stage of the gate); anything else does not.
#   IMAGE_ONLY    true for a manual run that only builds and pushes the image, whatever DEPLOY_IMAGE says.
#   GITHUB_OUTPUT receives image=off|registry (what the hook sends) and image_build=true|false (whether the image job runs).
# Test: .github/scripts/deploy-workflow.test.mjs.
set -euo pipefail

mode="${DEPLOY_IMAGE:-off}"
case "$mode" in
  off | registry) ;;
  *)
    echo "::warning::DEPLOY_IMAGE must be off or registry, got '${mode}': the host builds this deploy."
    mode=off
    ;;
esac

build=false
if [ "${IMAGE_ONLY:-false}" = true ]; then
  build=true
elif [ "$mode" = registry ] && [ "${PUBLISH:-}" = true ]; then
  build=true
fi

echo "DEPLOY_IMAGE=${mode}, image built in this run: ${build}."
{
  echo "image=$mode"
  echo "image_build=$build"
} >> "${GITHUB_OUTPUT:-/dev/stdout}"
