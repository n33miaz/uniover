#!/usr/bin/env bash
# Espera o check agregador do CI (ci-ok) do commit terminar verde antes de um deploy contínuo.
#
# Entrada (variáveis de ambiente):
#   GH_TOKEN          token para a API do GitHub (o github.token do workflow; precisa de actions: read).
#   GH_REPO           dono/repositório (padrão: GITHUB_REPOSITORY).
#   HEAD_SHA          commit consultado (padrão: GITHUB_SHA).
#   CHECK_NAME        nome do job agregador (padrão: ci-ok).
#   WORKFLOW          arquivo do workflow de CI (padrão: ci.yml).
#   GH_BRANCH         branch de produção do push (padrão: GITHUB_REF_NAME).
#   TIMEOUT_MINUTES   tempo máximo de espera (padrão: 50).
#   POLL_SECONDS      pausa entre consultas (padrão: 30).
#   REUSE_TREE        on (padrão) ou off: aceitar um ci-ok verde que já testou a mesma árvore (ver abaixo).
#   REUSE_POLLS       em quantas das primeiras consultas procurar essa árvore testada (padrão: 3).
#   WAIT_CI           on (default) or off: whether an unfinished push run holds the deploy (see below).
#   TREE_ARTIFACT_PREFIX  prefixo do artefato que o ci-ok verde publica com a árvore testada (padrão: ci-ok-tree-).
#
# Saída: termina 0 quando o check completa com sucesso; termina 1 quando completa com outra conclusão,
# quando não termina verde dentro do prazo ou quando faltam GH_REPO/HEAD_SHA. Consulta com erro (rede,
# API) é transitória: o laço tenta de novo até o prazo. Vale a execução mais recente do check (a API pode
# trazer várias, por exemplo depois de um re-run). A decisão vem só da execução do WORKFLOW disparada por push na
# branch de produção, no HEAD_SHA: um ci-ok verde de pull request no mesmo commit não vale.
#
# Tree reuse: while that push run has not finished, a green ci-ok that already tested the byte-identical tree (git tree
# hash of HEAD_SHA) also releases the deploy. The evidence is the artifact `<TREE_ARTIFACT_PREFIX><tree>` that ci-ok
# uploads after a green summary, from the checked-out commit (the PR's test merge commit). It only counts when the
# artifact has not expired, its run is the WORKFLOW of this same repository (a fork's run is ignored), the WORKFLOW file
# at that run's head commit is the same blob as at HEAD_SHA (a pull request that edits it could upload a forged
# artifact name) and the latest attempt of that run's ci-ok is green. A push run of HEAD_SHA that completed red always
# wins: the deploy fails.
#
# WAIT_CI=off: the push run is queried once and only a ci-ok that already completed red stops the deploy. An unfinished
# or missing push run releases it with a notice, and an API error with a warning: the commit can go live before its own
# push run ends, and the check that vouches for it is the pull request run.
set -euo pipefail

check="${CHECK_NAME:-ci-ok}"
repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
sha="${HEAD_SHA:-${GITHUB_SHA:-}}"
workflow="${WORKFLOW:-ci.yml}"
branch="${GH_BRANCH:-${GITHUB_REF_NAME:-}}"
timeout_minutes="${TIMEOUT_MINUTES:-50}"
poll_seconds="${POLL_SECONDS:-30}"
reuse_tree="${REUSE_TREE:-on}"
reuse_polls="${REUSE_POLLS:-3}"
wait_ci="${WAIT_CI:-on}"
artifact_prefix="${TREE_ARTIFACT_PREFIX:-ci-ok-tree-}"

if [ -z "$repo" ] || [ -z "$sha" ] || [ -z "$branch" ]; then
  echo "::error::wait-for-ci precisa de GH_REPO (ou GITHUB_REPOSITORY), HEAD_SHA (ou GITHUB_SHA) e GH_BRANCH (ou GITHUB_REF_NAME)."
  exit 1
fi
if [[ ! "$timeout_minutes" =~ ^[0-9]+$ || ! "$poll_seconds" =~ ^[0-9]+$ || ! "$reuse_polls" =~ ^[0-9]+$ ]]; then
  echo "::error::TIMEOUT_MINUTES, POLL_SECONDS e REUSE_POLLS devem ser números inteiros, vieram '${timeout_minutes}', '${poll_seconds}' e '${reuse_polls}'."
  exit 1
fi
case "$reuse_tree" in on | off) ;; *)
  echo "::error::REUSE_TREE deve ser on ou off, veio '${reuse_tree}'."
  exit 1
  ;;
esac

case "$wait_ci" in on | off) ;; *)
  echo "::error::WAIT_CI must be on or off, got '${wait_ci}'."
  exit 1
  ;;
esac

# `status conclusion` of the latest ci-ok job of a run, `pending` without one; fails on an API error.
check_state() {
  gh api "repos/$repo/actions/runs/$1/jobs?filter=latest&per_page=100" |
    jq -r --arg name "$check" '(.jobs // []) | map(select(.name == $name)) | if length == 0 then "pending" else (max_by(.id) | .status + " " + (.conclusion // "")) end' | tr -d '\r'
}

# Blob sha of the workflow file at commit $1, or nothing (also on an API error or a non-file answer).
workflow_blob() {
  gh api "repos/$repo/contents/.github/workflows/$workflow?ref=$1" 2>/dev/null |
    jq -r 'if type == "object" and .type == "file" then (.sha // "") else "" end' 2>/dev/null | tr -d '\r' || true
}

# Prints the id of a run that proves the tree green (see the header), or nothing. Any API error counts as no proof.
# The artifact name is chosen by the workflow file the run executed, which a pull request can change: the run only
# vouches for the tree when the workflow file at its head commit is the same blob as at HEAD_SHA.
tested_tree_run() {
  local ids id owner run_head head_blob
  head_blob=$(workflow_blob "$sha")
  [[ "$head_blob" =~ ^[0-9a-f]{40}$ ]] || return 0
  ids=$(gh api "repos/$repo/actions/artifacts?name=${artifact_prefix}${tree}&per_page=100" |
    jq -r '(.artifacts // [])[] | select(.expired == false and .workflow_run.repository_id == .workflow_run.head_repository_id) | .workflow_run.id' | tr -d '\r' |
    sort -rnu | sed -n "1,5p") || return 0
  for id in $ids; do
    owner=$(gh api "repos/$repo/actions/runs/$id" |
      jq -r --arg repo "$repo" --arg path ".github/workflows/$workflow" \
        'if .path == $path and .repository.full_name == $repo and .head_repository.full_name == $repo and ((.head_sha // "") | test("^[0-9a-f]+$")) then "same-repo " + .head_sha else "other" end' | tr -d '\r') || continue
    [ "${owner%% *}" = same-repo ] || continue
    run_head="${owner#same-repo }"
    [ "$(workflow_blob "$run_head")" = "$head_blob" ] || continue
    if [ "$(check_state "$id" 2>/dev/null || true)" = "completed success" ]; then
      echo "$id"
      return 0
    fi
  done
}

tree=""
if [ "$wait_ci" = on ] && [ "$reuse_tree" = on ]; then
  tree=$(gh api "repos/$repo/git/commits/$sha" | jq -r '.tree.sha // empty' | tr -d '\r') || tree=""
  if [[ ! "$tree" =~ ^[0-9a-f]{40}$ ]]; then
    echo "Árvore do commit ${sha:0:12} não lida: sem reaproveitamento, só a execução de push vale."
    tree=""
  fi
fi

deadline=$(( $(date +%s) + timeout_minutes * 60 ))
attempt=0
if [ "$wait_ci" = on ]; then
  echo "Aguardando o check '${check}' do commit ${sha:0:12} (prazo: ${timeout_minutes} min)."
fi
while :; do
  attempt=$((attempt + 1))
  state=""
  # Primeiro a execução mais recente do ci.yml de push na branch de produção para o commit; sem ela, `pending`.
  # Depois o job agregador dela: `status conclusion` (conclusion vazia enquanto não completa), ou `pending`.
  run_id=""
  if run_id=$(gh api "repos/$repo/actions/workflows/$workflow/runs?head_sha=$sha&event=push&branch=$branch&per_page=20" |
    jq -r '(.workflow_runs // []) | if length == 0 then "" else (max_by(.id) | .id | tostring) end' | tr -d '\r'); then
    if [ -z "$run_id" ]; then
      state="pending"
    elif ! state=$(check_state "$run_id"); then
      state=""
    fi
  fi
  if [ "$wait_ci" = off ] && [ "${state%% *}" != completed ]; then
    if [ -n "$state" ]; then
      echo "::notice::WAIT_CI=off: '${check}' of the push run of commit ${sha:0:12} has not finished; the deploy goes on without waiting for it."
    else
      echo "::warning::WAIT_CI=off: the push run of commit ${sha:0:12} could not be read; the deploy goes on without knowing its '${check}'."
    fi
    exit 0
  fi
  # Only while the push run is known and not finished: a red push run is never overridden, an API error never reuses.
  if [ -n "$tree" ] && [ "$attempt" -le "$reuse_polls" ] && [ -n "$state" ] && [ "${state%% *}" != completed ]; then
    reused=$(tested_tree_run || true)
    if [ -n "$reused" ]; then
      echo "::notice::a execução ${reused} do ${workflow} terminou o '${check}' verde na mesma árvore ${tree:0:12} do commit ${sha:0:12}: sem esperar a execução de push."
      exit 0
    fi
  fi
  case "$state" in
    "completed success")
      echo "O check '${check}' terminou verde no commit ${sha:0:12} (consulta ${attempt})."
      exit 0
      ;;
    "completed "*)
      echo "::error::o check '${check}' terminou com a conclusão '${state#completed }' no commit ${sha:0:12}: o deploy contínuo não segue sem CI verde."
      exit 1
      ;;
    pending | queued | in_progress | "queued " | "in_progress ")
      ;;
    "")
      echo "A consulta ${attempt} falhou (API ou resposta inesperada); tentando de novo."
      ;;
    *)
      echo "A consulta ${attempt} devolveu '${state}'; tentando de novo."
      ;;
  esac
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::o check '${check}' não terminou verde no commit ${sha:0:12} em ${timeout_minutes} min."
    exit 1
  fi
  # Never sleep past the deadline, whatever POLL_SECONDS says.
  pause=$((deadline - $(date +%s)))
  [ "$pause" -le "$poll_seconds" ] || pause="$poll_seconds"
  [ "$pause" -le 0 ] || sleep "$pause"
done
