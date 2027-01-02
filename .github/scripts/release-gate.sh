#!/usr/bin/env bash
# Decide se uma execução do Deploy pode seguir para a publicação.
#
# Entrada (variáveis de ambiente):
#   EVENT_NAME    nome do evento do GitHub (push, workflow_dispatch...)
#   HEAD_MESSAGE  mensagem completa do commit de head do push (só a primeira linha, o assunto, conta)
#   PRODUCTION_QUEUE  `true` ou `false`: se o push entrou no grupo de concorrência da produção (a triagem do
#                     deploy.yml). Obrigatória no push; ignorada nos outros eventos.
#   DEPLOY_MODE   `release` (padrão) ou `continuous` (a variável de repositório, mesma triagem do deploy.yml):
#                 no modo contínuo todo push publica; no release só o commit de release. Outro valor falha.
#
#   SKIP_SUPERSEDED  on (default) or off: whether a continuous push that is no longer the tip of the branch stops here.
#   DEPLOY_GROUP_MINUTES  0 (default) to 60: how long after the last successful publication a continuous push waits, so
#                 the pushes of that time publish once (see "Grouping"). 0 or empty never waits.
#   DEPLOY_MAX_STALE_MINUTES  0 to 1440, 20 by default (also when empty): how old the last successful publication may get
#                 before a push that is no longer the tip publishes anyway (see "Staleness"). 0 never does.
#   GH_TOKEN, GH_REPO, HEAD_SHA, GH_BRANCH, CURRENT_RUN_ID, DEPLOY_WORKFLOW  used only by these three checks (defaults: the
#                 GITHUB_* variables of the run and deploy.yml; the token needs contents: read and actions: read).
#
# Saída: imprime `publish=true|false` e `release_commit=true|false` e, se GITHUB_OUTPUT existir, grava as
# mesmas linhas nele. `release_commit` diz se a execução tenta uma publicação de release (assunto de release
# ou execução manual); no modo contínuo, um push comum publica como pré-versão dev (o job version decide o
# número e espera o ci-ok do commit em wait-for-ci.sh).
#
# Regras:
#   - workflow_dispatch segue sempre: a execução manual e o ensaio do alerta não dependem do commit.
#   - push segue só se o assunto do commit de head é exatamente `chore: release x.y.z` (SemVer sem sufixo)
#     ou se DEPLOY_MODE é `continuous`.
#   - qualquer outro evento não publica; evento vazio falha.
#   - no push, quem publica precisa estar na fila da produção. Os demais pushes encerram com publish=false.
#   - a continuous push (never a release, a manual run or the drill) whose commit is no longer the tip of the branch
#     ends with publish=false, green, so several merges in a row deploy once. Only when the tip has a newer Deploy run of
#     its own: a tip pushed with [skip ci] has none. An unreadable tip or run list deploys as before.
#
# Grouping (DEPLOY_GROUP_MINUTES=N): a continuous push that would publish less than N minutes after the last successful
# `deploy` job of the branch waits for the rest of that time. Every 30 s, and once more at the end, it looks at the queue:
#   - a newer push will publish (the superseded rule above): this one stops green and the newer one takes over the wait.
#     The end of the wait depends only on the last publication, so new pushes never extend it;
#   - a manual run or a release is pending in the production queue: this push publishes at once and frees the queue. It
#     does not leave its commit to a manual run, which publishes nothing when VERSION already has a tag on another commit.
# A release, a manual run and the alert drill never wait. SKIP_SUPERSEDED=off deploys each push, so it never waits either.
# An unreadable queue or tip, or a value outside 0 to 60, warns and publishes. The last publication is read once more when
# it cannot be read; if that fails too, nothing says that a newer version is not already live, so the tip is read again:
#   - this push is still the tip: it warns and publishes;
#   - a newer push will publish: this one follows the superseded rule (see "Staleness");
#   - it is not known to be the tip and no newer run is known to carry it: the gate fails, so that somebody looks at it.
#
# Staleness (DEPLOY_MAX_STALE_MINUTES=M): with merges arriving faster than the gate runs, no push is still the tip and
# none would publish. So a superseded push, at the start or during the grouping wait, publishes when the last successful
# `deploy` job of the branch ended M minutes ago or more, and only when it is proved that no newer run has published: an
# older commit never replaces a newer one. The proof reads the runs of the branch, newest first, 100 per page, until it
# reaches this run, at most ORDER_PAGES pages. An answer that cannot be read is read once more; if that fails too, or the
# pages end first, the order is unknown: the push warns and stops, and the newer one publishes. A value outside 0 to 1440
# warns and sets no minimum age: the push publishes with the same proof.
#
# A checagem é só pelo assunto; a validação de VERSION, tags e metadados continua na etapa version do Deploy.
set -euo pipefail

# Pages of 100 runs read to prove that no newer run has published (see "Staleness").
ORDER_PAGES=3
RELEASE_SUBJECT='^chore: release [0-9]+\.[0-9]+\.[0-9]+$'

event="${EVENT_NAME:-}"
message="${HEAD_MESSAGE:-}"
subject="${message%%$'\n'*}"
subject="${subject%$'\r'}"
mode="${DEPLOY_MODE:-release}"

case "$mode" in
  release | continuous) ;;
  *)
    echo "::error::DEPLOY_MODE deve ser 'release' ou 'continuous', veio '${mode}'. Confira a variável do repositório."
    exit 1
    ;;
esac

# Sem evento é erro de ligação no workflow, não "nada a publicar": falhar faz o notify avisar, em vez de um release
# ficar sem publicar em silêncio.
if [ -z "$event" ]; then
  echo "::error::EVENT_NAME vazio: o gate não sabe de que evento veio a execução."
  exit 1
fi

repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
sha="${HEAD_SHA:-${GITHUB_SHA:-}}"
branch="${GH_BRANCH:-${GITHUB_REF_NAME:-}}"
run="${CURRENT_RUN_ID:-${GITHUB_RUN_ID:-}}"
workflow="${DEPLOY_WORKFLOW:-deploy.yml}"

# Prints the commit at the tip of the branch. Fails on an unreadable answer.
branch_tip() {
  local tip
  tip=$(gh api "repos/$repo/git/ref/heads/$branch" | jq -r '.object.sha // empty' | tr -d '\r') || return 1
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || return 1
  echo "$tip"
}

# Succeeds and prints the tip of the branch when a newer Deploy run will publish it instead of this commit. Otherwise it
# fails and this run goes on: 1 when there is no such run, 2 when that could not be read (API error, unexpected answer).
superseded_by() {
  local tip newer
  [ -n "$repo" ] && [ -n "$sha" ] && [ -n "$branch" ] && [[ "$run" =~ ^[0-9]+$ ]] || return 2
  tip=$(branch_tip) || return 2
  [ "$tip" != "$sha" ] || return 1
  newer=$(gh api "repos/$repo/actions/workflows/$workflow/runs?head_sha=$tip&event=push&branch=$branch&per_page=20" |
    jq -r --argjson run "$run" '[.workflow_runs[] | select(.id > $run)] | length' | tr -d '\r') || return 2
  [[ "$newer" =~ ^[0-9]+$ ]] || return 2
  [ "$newer" -gt 0 ] || return 1
  echo "$tip"
}

# Runs a read and, when it fails, once more after a short pause.
read_twice() {
  "$@" && return 0
  sleep 5
  "$@"
}

# Prints when (epoch) the last successful `deploy` job of run $1 ended, or 0 when it has none. $2 is `latest` for the last
# attempt of the run or `all` for every attempt. Fails on an unreadable answer, or when jobs are missing from it and none
# of the others published.
deploy_ended() {
  local ended
  ended=$(gh api "repos/$repo/actions/runs/$1/jobs?filter=$2&per_page=100" |
    jq -r '([.jobs[] | select(.name == "deploy" and .conclusion == "success") | .completed_at | fromdateiso8601] | max // 0) as $ended
      | if $ended == 0 and (.total_count // 0) > (.jobs | length) then error("incomplete list") else $ended end' |
    tr -d '\r') || return 1
  [[ "$ended" =~ ^[0-9]+$ ]] || return 1
  echo "$ended"
}

# Prints when (epoch) the last successful `deploy` job of the branch ended, or 0 when none ended after $1. Fails on an
# unreadable answer. A run is updated after its jobs end, so the newest updates come first and the older ones are skipped.
last_publication() {
  local since="$1" last=0 runs id updated ended
  runs=$(gh api "repos/$repo/actions/workflows/$workflow/runs?branch=$branch&per_page=100" |
    jq -r --argjson since "$since" --argjson run "${run:-0}" '
      [.workflow_runs[] | select(.id != $run and .status != "pending" and .status != "queued")
        | {id, updated: (.updated_at | fromdateiso8601)} | select(.updated > $since)]
      | sort_by(-.updated)[] | "\(.id) \(.updated)"' | tr -d '\r') || return 1
  while read -r id updated; do
    [ -n "$id" ] || break
    [ "$updated" -gt "$last" ] || continue
    ended=$(deploy_ended "$id" latest) || return 1
    [ "$ended" -le "$last" ] || last="$ended"
  done <<< "$runs"
  echo "$last"
}

# Prints page $1 of the runs of the branch, newest first: `reached` or `more`, whether the page gets to this run or to an
# older one, then the id of each run that may have published after $2 or is newer than this one. A run waiting for its
# first attempt published nothing; one waiting to run again may have. Fails on an unreadable answer.
order_page() {
  local answer
  answer=$(gh api "repos/$repo/actions/workflows/$workflow/runs?branch=$branch&per_page=100&page=$1" |
    jq -r --argjson since "$2" --argjson run "$run" '
      (if any(.workflow_runs[]; .id <= $run) then "reached" else "more" end),
      ([.workflow_runs[]
        | select(.id != $run and ((.status != "pending" and .status != "queued") or (.run_attempt // 1) > 1))
        | {id, updated: (.updated_at | fromdateiso8601)} | select(.updated > $since or .id > $run)]
      | sort_by(-.updated)[] | .id)' | tr -d '\r') || return 1
  [ -n "$answer" ] || return 1
  echo "$answer"
}

# Succeeds when it is proved that no run newer than this one has published and that no other run published after $1. Fails
# with 1 when one has, and with 2 when that is unknown: an answer that failed twice, or more than ORDER_PAGES pages.
none_published() {
  local since="$1" page answer id ended
  for ((page = 1; page <= ORDER_PAGES; page++)); do
    answer=$(read_twice order_page "$page" "$since") || return 2
    while read -r id; do
      [[ "$id" =~ ^[0-9]+$ ]] || continue
      ended=$(read_twice deploy_ended "$id" all) || return 2
      [ "$ended" -gt 0 ] || continue
      [ "$id" -lt "$run" ] && [ "$ended" -le "$since" ] || return 1
    done <<< "$answer"
    [ "${answer%%$'\n'*}" != reached ] || return 0
  done
  return 2
}

# Succeeds when this push, no longer the tip, publishes anyway (see "Staleness").
publishes_stale() {
  local value="${DEPLOY_MAX_STALE_MINUTES:-20}" window=0 status=0
  if [[ "$value" =~ ^0*([0-9]{1,4})$ ]] && [ "$((10#${BASH_REMATCH[1]}))" -le 1440 ]; then
    window=$((10#${BASH_REMATCH[1]} * 60))
    [ "$window" -gt 0 ] || return 1
  else
    echo "::warning::DEPLOY_MAX_STALE_MINUTES must be a whole number from 0 to 1440, got '${value}': this push publishes only if no newer one has."
  fi
  none_published "$(($(date +%s) - window))" || status=$?
  if [ "$status" -eq 2 ]; then
    echo "::warning::it could not be proved that no newer run has published: this push does not publish, the newer push will."
  fi
  [ "$status" -eq 0 ] || return 1
  echo "::notice::no longer the tip, but the last publication is older than DEPLOY_MAX_STALE_MINUTES allows: this push publishes."
}

# Prints `manual run` or `release` when one is pending in the production queue, which this run holds while it waits, or
# nothing. The branch does not matter: every run of the group is held. Fails on an unreadable answer.
urgent_pending() {
  gh api "repos/$repo/actions/workflows/$workflow/runs?status=pending&per_page=100" |
    jq -r --arg release "$RELEASE_SUBJECT" '
      [.workflow_runs[]
        | if .event == "workflow_dispatch" then "manual run"
          elif .event == "push" and ((.head_commit.message // "") | split("\n")[0] // "" | rtrimstr("\r") | test($release)) then "release"
          else empty end] | first // ""' | tr -d '\r'
}

# Waits until this push may publish (see "Grouping"). Sets `superseded` when a newer push takes over instead.
wait_for_group() {
  local value="${DEPLOY_GROUP_MINUTES:-0}" window now last deadline pause status urgent tip
  if [[ ! "$value" =~ ^0*([0-9]{1,2})$ ]] || [ "$((10#${BASH_REMATCH[1]}))" -gt 60 ]; then
    echo "::warning::DEPLOY_GROUP_MINUTES must be a whole number from 0 to 60, got '${value}': this push publishes now."
    return 0
  fi
  window=$((10#${BASH_REMATCH[1]} * 60))
  [ "$window" -gt 0 ] || return 0
  now=$(date +%s)
  if ! last=$(read_twice last_publication "$((now - window))"); then
    # The tip may have moved since the first look.
    tip=$(read_twice branch_tip) || tip=""
    if [ -n "$tip" ] && [ "$tip" = "$sha" ]; then
      echo "::warning::the last publication could not be read: this push is the tip of the branch and publishes now."
      return 0
    fi
    if superseded=$(superseded_by); then
      ! publishes_stale || superseded=""
      return 0
    fi
    echo "::error::the last publication could not be read and this commit is not known to be the tip of the branch: nothing is published. Re-run the Deploy."
    exit 1
  fi
  # A publication dated ahead of this clock counts as one that ended now.
  [ "$last" -le "$now" ] || last="$now"
  deadline=$((last + window))
  [ "$now" -lt "$deadline" ] || return 0
  echo "The last publication ended $((now - last)) s ago: this push waits up to $((deadline - now)) s to group the next ones."
  while :; do
    status=0
    superseded=$(superseded_by) || status=$?
    if [ "$status" -eq 0 ]; then
      ! publishes_stale || superseded=""
      return 0
    fi
    superseded=""
    if [ "$status" -ne 1 ]; then
      echo "::warning::the tip of the branch could not be read: this push publishes now."
      return 0
    fi
    now=$(date +%s)
    [ "$now" -lt "$deadline" ] || return 0
    if ! urgent=$(urgent_pending); then
      echo "::warning::the production queue could not be read: this push publishes now."
      return 0
    fi
    if [ -n "$urgent" ]; then
      echo "::notice::a ${urgent} is in the production queue: this push publishes now, without the rest of the wait."
      return 0
    fi
    pause=$((deadline - now))
    [ "$pause" -le 30 ] || pause=30
    sleep "$pause"
  done
}

queue="${PRODUCTION_QUEUE:-}"

publish=false
release_commit=false
case "$event" in
  workflow_dispatch)
    publish=true
    release_commit=true
    ;;
  push)
    if printf '%s\n' "$subject" | grep -Eq "$RELEASE_SUBJECT"; then
      release_commit=true
    fi
    publish="$release_commit"
    if [ "$mode" = continuous ]; then
      publish=true
    fi
    case "$publish:$queue" in
      true:true | false:true | false:false) ;;
      true:false)
        echo "::error::o push publica (release ou modo contínuo), mas ficou fora da fila da produção. Confira a triagem do Deploy."
        exit 1
        ;;
      *)
        echo "::error::PRODUCTION_QUEUE deve ser true ou false no push, veio '${queue}'."
        exit 1
        ;;
    esac
    ;;
esac

superseded=""
if [ "$event" = push ] && [ "$publish" = true ] && [ "$release_commit" = false ]; then
  case "${SKIP_SUPERSEDED:-on}" in
    on)
      if superseded=$(superseded_by); then
        if publishes_stale; then superseded=""; else publish=false; fi
      else
        superseded=""
        wait_for_group
        [ -z "$superseded" ] || publish=false
      fi
      ;;
    off) ;;
    *) echo "::warning::SKIP_SUPERSEDED must be on or off, got '${SKIP_SUPERSEDED}': this push deploys." ;;
  esac
fi

if [ -n "$superseded" ]; then
  echo "::notice::this commit is no longer the tip of the branch: the deploy of ${superseded:0:12} carries it, nothing is published here."
elif [ "$publish" = "true" ]; then
  if [ "$release_commit" = "true" ]; then
    echo "::notice::o commit de head é um release (ou a execução é manual): a publicação de release segue."
  else
    echo "::notice::modo contínuo: o push comum segue para a publicação como pré-versão dev."
  fi
else
  echo "::notice::o commit de head não é um release (chore: release x.y.z): nada é publicado nesta execução."
fi

echo "publish=$publish"
echo "release_commit=$release_commit"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "publish=$publish"
    echo "release_commit=$release_commit"
  } >> "$GITHUB_OUTPUT"
fi
