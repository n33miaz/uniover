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
#   ON_SUPERSEDED     fail (default), stop or go: what a push run cancelled by a newer commit means (see below).
#   GITHUB_OUTPUT     with ON_SUPERSEDED=stop, receives superseded=true when the deploy must stop.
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
# wins: the deploy fails. The API does not tell which test merge commit a run used, hence the head commit: a pull request
# with an older WORKFLOW file than HEAD_SHA is no proof and the deploy waits for the push run. A run vouches for a tree
# only when its own head commit has that tree.
#
# Push run that ended without a finished ci-ok (it may have no job at all): its own conclusion decides.
#   - replaced by a newer commit while it waited (`cancelled`, see "Superseded run"): it proves nothing against the
#     commit, so a tested tree still releases the deploy (not with ON_SUPERSEDED=fail);
#   - any other end but `success` (`failure`, `timed_out`, `startup_failure`, or `cancelled` after a job failed, at the
#     branch tip or with an unreadable answer): red. The deploy fails at once, with WAIT_CI=off too, whatever tree was tested.
#
# WAIT_CI=off: the push run is queried once and only one that already completed red stops the deploy. An unfinished
# or missing push run releases it with a notice, and an API error with a warning: the commit can go live before its own
# push run ends, and the check that vouches for it is the pull request run.
#
# Superseded run: a newer push to develop replaces the run of an older one that is still waiting, which then ends
# `cancelled` with no job at all (a run cancelled after it started ends with ci-ok as `failure`). It counts as superseded,
# not red, only when the run itself ended `cancelled`, no other job of it failed and the branch tip is already another
# commit; an unreadable answer never counts as superseded. WAIT_CI=off then goes on, as with any unfinished run.
# With WAIT_CI=on a tested tree still releases the deploy; without one, `stop` exits 0 with superseded=true (nothing
# unproven goes live, the newer commit has its own deploy) and `go` exits 0, for a caller that already had the proof.
# `fail` treats the run as red, also at once when it has no ci-ok job to wait for: a release must never be dropped, and
# its CI run is not replaced by newer commits.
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
on_superseded="${ON_SUPERSEDED:-fail}"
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

case "$on_superseded" in fail | stop | go) ;; *)
  echo "::error::ON_SUPERSEDED must be fail, stop or go, got '${on_superseded}'."
  exit 1
  ;;
esac

# Whether run $1, which ended `cancelled`, was cancelled by a newer commit (see the header).
superseded_run() {
  local broken tip
  broken=$(gh api "repos/$repo/actions/runs/$1/jobs?filter=latest&per_page=100" |
    jq -r --arg name "$check" '.jobs | map(select(.name != $name and (.conclusion == "failure" or .conclusion == "timed_out"))) | length' | tr -d '\r') || return 1
  [ "$broken" = 0 ] || return 1
  tip=$(gh api "repos/$repo/git/ref/heads/$branch" | jq -r '.object.sha // empty' | tr -d '\r') || return 1
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] && [ "$tip" != "$sha" ]
}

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
  local ids id owner run_head head_blob run_tree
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
    run_tree=$(gh api "repos/$repo/git/commits/$run_head" | jq -r '.tree.sha // empty' | tr -d '\r') || continue
    [[ "$run_tree" =~ ^[0-9a-f]{40}$ ]] && [ "$run_tree" = "$tree" ] || continue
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
settling=0
if [ "$wait_ci" = on ]; then
  echo "Aguardando o check '${check}' do commit ${sha:0:12} (prazo: ${timeout_minutes} min)."
fi
while :; do
  attempt=$((attempt + 1))
  state=""
  # Primeiro a execução mais recente do ci.yml de push na branch de produção para o commit; sem ela, `pending`.
  # Depois o job agregador dela: `status conclusion` (conclusion vazia enquanto não completa), ou `pending`.
  run_id=""
  run_state=""
  if run=$(gh api "repos/$repo/actions/workflows/$workflow/runs?head_sha=$sha&event=push&branch=$branch&per_page=20" |
    jq -r '(.workflow_runs // []) | if length == 0 then "" else (max_by(.id) | "\(.id) \(.status // "") \(.conclusion // "")") end' | tr -d '\r'); then
    run_id="${run%% *}"
    run_state="${run#* }"
    if [ -z "$run_id" ]; then
      state="pending"
    elif ! state=$(check_state "$run_id"); then
      state=""
    fi
  fi
  if [ "$on_superseded" != fail ] && [ -n "$run_id" ] && [ "$state" != "completed success" ]; then
    if [ "$run_state" = "completed cancelled" ] && superseded_run "$run_id"; then
      state="superseded"
    elif [[ "$state" = completed\ * && "$run_state" != completed\ * ]] && [ "$settling" -lt 6 ]; then
      # ci-ok is the last job: the run gets its own conclusion a moment later, and only that tells cancelled from red.
      settling=$((settling + 1))
      sleep "$((poll_seconds < 5 ? poll_seconds : 5))"
      continue
    fi
  fi
  # A run that ended without success never gets a green ci-ok: there is nothing to wait for and no tree overrides it.
  if [[ "$run_state" = completed\ * && "$run_state" != "completed success" && -n "$state" && "$state" != superseded && "$state" != completed\ * ]]; then
    state="$run_state"
  fi
  if [ "$wait_ci" = off ] && [ "${state%% *}" != completed ]; then
    if [ -n "$state" ]; then
      echo "::notice::WAIT_CI=off: '${check}' of the push run of commit ${sha:0:12} has not finished or a newer commit cancelled it; the deploy goes on without waiting for it."
    else
      echo "::warning::WAIT_CI=off: the push run of commit ${sha:0:12} could not be read; the deploy goes on without knowing its '${check}'."
    fi
    exit 0
  fi
  # Only while the push run is known and not finished: a red push run is never overridden, an API error never reuses.
  if [ -n "$tree" ] && { [ "$attempt" -le "$reuse_polls" ] || [ "$state" = superseded ]; } && [ -n "$state" ] && [ "${state%% *}" != completed ]; then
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
    superseded)
      if [ "$on_superseded" = stop ]; then
        echo "superseded=true"
        [ -z "${GITHUB_OUTPUT:-}" ] || echo "superseded=true" >> "$GITHUB_OUTPUT"
        echo "::notice::a newer commit cancelled the CI run of ${sha:0:12}: this deploy stops here, the newer one follows."
      else
        echo "::notice::a newer commit cancelled the CI run of ${sha:0:12}, which had already been released: the deploy goes on."
      fi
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
