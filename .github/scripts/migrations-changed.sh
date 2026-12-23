#!/usr/bin/env bash
# Decides whether the migrate job must build and apply the migration bundles for HEAD_SHA.
#
# The baseline is the commit of the most recent run of the deploy workflow on this branch whose `migrate` job (latest
# attempt) succeeded: the database already holds every migration of that commit. A rebase merge pushes several commits
# at once, so comparing with HEAD^ is not enough; the diff goes from that baseline to HEAD_SHA. Any doubt builds:
# skipping disabled, a manual run (ALWAYS_BUILD_EVENTS), no baseline, an API error, a baseline that is not an ancestor
# of HEAD_SHA, a changed path that can alter what the bundles apply (MIGRATION_PATHS), or a
# MIGRATION_PATHS with no expression in it.
#
# Input (environment):
#   GH_TOKEN          token for the GitHub API (actions: read).
#   GH_REPO           owner/repository (default: GITHUB_REPOSITORY).
#   HEAD_SHA          commit being deployed (default: GITHUB_SHA); must be in the local clone, with its history.
#   GH_BRANCH         production branch of the push (default: GITHUB_REF_NAME).
#   CURRENT_RUN_ID    this run, never its own baseline (default: GITHUB_RUN_ID).
#   DEPLOY_WORKFLOW   workflow file (default: deploy.yml).
#   MIGRATE_JOB       job that applies the migrations (default: migrate).
#   STOP_STEP         step of that job that runs only when it stopped without migrating, because a newer commit had
#                     cancelled its CI: such a job ends green but is no baseline (default: Stop without migrating (superseded)).
#   SKIP_UNCHANGED    on (default) or off: off always builds.
#   GITHUB_EVENT_NAME event of the run (set by Actions).
#   ALWAYS_BUILD_EVENTS  space-separated events that always build (default: workflow_dispatch, the manual run used
#                     after the database moved back, e.g. a point-in-time restore). Empty keeps the default; a value
#                     that names no event, such as `none`, turns it off.
#   MAX_RUNS          how many recent completed runs to look at (default: 30).
#   MIGRATION_PATHS   extended regular expressions, one per line, of the paths that require the bundles (default below; includes the CI workflow and the integration-test selector).
#   GITHUB_OUTPUT     receives build=true|false and baseline=<sha or empty>.
set -euo pipefail

repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
sha="${HEAD_SHA:-${GITHUB_SHA:-}}"
branch="${GH_BRANCH:-${GITHUB_REF_NAME:-}}"
current_run="${CURRENT_RUN_ID:-${GITHUB_RUN_ID:-}}"
workflow="${DEPLOY_WORKFLOW:-deploy.yml}"
migrate_job="${MIGRATE_JOB:-migrate}"
stop_step="${STOP_STEP:-Stop without migrating (superseded)}"
skip_unchanged="${SKIP_UNCHANGED:-on}"
max_runs="${MAX_RUNS:-30}"
event="${GITHUB_EVENT_NAME:-}"
always_build_events="${ALWAYS_BUILD_EVENTS:-workflow_dispatch}"
output="${GITHUB_OUTPUT:-/dev/stdout}"
default_paths='^apps/api/src/Modules/[^/]+/[^/]+/Persistence/
^apps/api/src/Modules/[^/]+/[^/]+/[^/]+\.csproj$
^apps/api/src/UniOver\.BuildingBlocks\.Persistence/
^apps/api/(Directory\.Build\.props|Directory\.Packages\.props|global\.json|UniOver\.slnx)$
^apps/api/scripts/(build-bundles|migrate-all)\.sh$
^\.github/workflows/(deploy|ci)\.yml$
^\.github/scripts/migrations-changed\.sh$
^\.github/scripts/(plan-api-parts\.sh|api-partitions\.json|run-api-tests\.sh|run-api-unit-tests\.sh|check-api-namespaces\.sh|check-api-parts\.sh|read-api-namespaces\.awk)$'
paths="${MIGRATION_PATHS:-$default_paths}"

decide() {
  {
    echo "build=$1"
    echo "baseline=$2"
  } >> "$output"
  exit 0
}

if [ -z "$repo" ] || [ -z "$sha" ] || [ -z "$branch" ]; then
  echo "::error::migrations-changed precisa de GH_REPO (ou GITHUB_REPOSITORY), HEAD_SHA (ou GITHUB_SHA) e GH_BRANCH (ou GITHUB_REF_NAME)."
  exit 1
fi
if [[ ! "$max_runs" =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::MAX_RUNS deve ser um inteiro positivo, veio '${max_runs}'."
  exit 1
fi
case "$skip_unchanged" in
  on)
    # After the database moved back (point-in-time restore, branch reset, manual rollback) the deploy history no
    # longer says what it holds: a manual run is the way to apply every migration again.
    if [ -n "$event" ] && [[ " $always_build_events " == *" $event "* ]]; then
      echo "Execução '${event}' (ALWAYS_BUILD_EVENTS): os bundles são gerados e aplicados."
      decide true ""
    fi
    ;;
  off)
    echo "SKIP_UNCHANGED=off: os bundles são gerados e aplicados."
    decide true ""
    ;;
  *)
    echo "::error::SKIP_UNCHANGED deve ser on ou off, veio '${skip_unchanged}'."
    exit 1
    ;;
esac

if ! runs=$(gh api "repos/$repo/actions/workflows/$workflow/runs?branch=$branch&status=completed&per_page=$max_runs" |
  jq -r '(.workflow_runs // []) | sort_by(.id) | reverse | .[] | "\(.id) \(.head_sha)"' | tr -d '\r'); then
  echo "::warning::não foi possível listar as execuções de ${workflow}: os bundles são gerados e aplicados."
  decide true ""
fi

baseline=""
while read -r run_id run_sha; do
  [ -n "$run_id" ] || continue
  [ "$run_id" != "$current_run" ] || continue
  if ! state=$(gh api "repos/$repo/actions/runs/$run_id/jobs?filter=latest&per_page=100" |
    jq -r --arg name "$migrate_job" --arg stop "$stop_step" '(.jobs // []) | map(select(.name == $name)) | if length == 0 then "" else (max_by(.id) | if any(.steps[]?; .name == $stop and .conclusion == "success") then "stopped" else (.conclusion // "") end) end' | tr -d '\r'); then
    echo "::warning::não foi possível ler os jobs da execução ${run_id}: os bundles são gerados e aplicados."
    decide true ""
  fi
  if [ "$state" = success ]; then
    baseline="$run_sha"
    echo "Última migração bem-sucedida: execução ${run_id}, commit ${run_sha:0:12}."
    break
  fi
done <<< "$runs"

if [ -z "$baseline" ]; then
  echo "Nenhuma das últimas ${max_runs} execuções de ${workflow} em ${branch} migrou com sucesso: os bundles são gerados e aplicados."
  decide true ""
fi
if ! git cat-file -e "${baseline}^{commit}" 2>/dev/null || ! git merge-base --is-ancestor "$baseline" "$sha" 2>/dev/null; then
  echo "O commit ${baseline:0:12} não é ancestral de ${sha:0:12} neste clone: os bundles são gerados e aplicados."
  decide true "$baseline"
fi

if ! changed=$(git -c core.quotepath=false diff --no-renames --name-only "$baseline" "$sha"); then
  echo "::warning::não foi possível comparar ${baseline:0:12} com ${sha:0:12}: os bundles são gerados e aplicados."
  decide true "$baseline"
fi
patterns=$(printf '%s\n' "$paths" | sed '/^[[:space:]]*$/d')
if [ -z "$patterns" ]; then
  echo "::warning::MIGRATION_PATHS has no expression: the bundles are built and applied."
  decide true "$baseline"
fi
# grep exits 1 when nothing matches (skip) and 2 on an error such as a malformed expression (build).
status=0
matches=$(printf '%s\n' "$changed" | grep -E -f <(printf '%s\n' "$patterns")) || status=$?
if [ "$status" -gt 1 ]; then
  echo "::warning::MIGRATION_PATHS inválido (grep saiu com ${status}): os bundles são gerados e aplicados."
  decide true "$baseline"
fi
if [ -n "$matches" ]; then
  echo "Mudanças desde ${baseline:0:12} que podem alterar as migrations:"
  printf '%s\n' "$matches" | sed -n '1,20p' | sed 's/^/  /'
  decide true "$baseline"
fi
echo "::notice::nenhuma migration mudou desde ${baseline:0:12} (último commit migrado): o job não gera nem aplica bundles."
decide false "$baseline"
