#!/usr/bin/env bash
# Prints the commit a push run of the CI compares with to choose its jobs.
#
# A newer push to develop replaces the CI run still waiting behind the one in progress, so comparing with the previous push
# alone would leave the changes of the replaced commit untested. The base is the commit of the newest push run on this branch that ran to the
# end (green or red) and is an ancestor of HEAD_SHA: the diff then also covers every cancelled commit in between.
# Without one, or on an API error, the base is the previous push (BEFORE_SHA), with a warning.
#
# Input (environment):
#   GH_TOKEN       token for the GitHub API (actions: read).
#   GH_REPO        owner/repository (default: GITHUB_REPOSITORY).
#   HEAD_SHA       commit being tested (default: GITHUB_SHA); must be in the local clone, with its history.
#   GH_BRANCH      branch of the push (default: GITHUB_REF_NAME).
#   BEFORE_SHA     commit the branch pointed to before the push.
#   WORKFLOW       workflow file (default: ci.yml).
#   MAX_RUNS       how many recent completed runs to look at (default: 100).
#   GITHUB_OUTPUT  receives base=<sha, or empty when not even the previous push is known>.
set -euo pipefail

repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
sha="${HEAD_SHA:-${GITHUB_SHA:-}}"
branch="${GH_BRANCH:-${GITHUB_REF_NAME:-}}"
before="${BEFORE_SHA:-}"
workflow="${WORKFLOW:-ci.yml}"
max_runs="${MAX_RUNS:-100}"
output="${GITHUB_OUTPUT:-/dev/stdout}"

if [ -z "$repo" ] || [ -z "$sha" ] || [ -z "$branch" ]; then
  echo "::error::ci-push-base needs GH_REPO (or GITHUB_REPOSITORY), HEAD_SHA (or GITHUB_SHA) and GH_BRANCH (or GITHUB_REF_NAME)."
  exit 1
fi

base=""
if commits=$(gh api "repos/$repo/actions/workflows/$workflow/runs?branch=$branch&event=push&status=completed&per_page=$max_runs" |
  jq -r '.workflow_runs | sort_by(.id) | reverse | .[] | select(.conclusion == "success" or .conclusion == "failure") | .head_sha' | tr -d '\r'); then
  for commit in $commits; do
    [ "$commit" != "$sha" ] || continue
    if git merge-base --is-ancestor "$commit" "$sha" 2> /dev/null; then
      base="$commit"
      echo "Comparing with ${base:0:12}, the last push whose CI ran to the end."
      break
    fi
  done
fi
if [ -z "$base" ]; then
  if [[ "$before" =~ ^[0-9a-f]{40}$ ]] && [[ ! "$before" =~ ^0+$ ]]; then
    base="$before"
  fi
  echo "::warning::no finished push run of ${workflow} was found for ${branch}: comparing with the previous push '${base:0:12}'."
fi
echo "base=$base" >> "$output"
