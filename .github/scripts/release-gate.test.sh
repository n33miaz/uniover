#!/usr/bin/env bash
# Casos do gate do Deploy (release-gate.sh): o que publica e o que não publica, nos modos release e continuous.
# Uso: bash .github/scripts/release-gate.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
gate="$here/release-gate.sh"
failures=0
total=0

# The fake gh: the branch tip is FAKE_TIP (empty = API error) and FAKE_TIP_RUNS the ids of its Deploy runs, separated by
# commas (unset = API error). Run 40 made the last publication of the older runs, FAKE_AGE seconds ago (0 by default). The
# run list, in pages of 100, also has this run and FAKE_NEWER newer ones (1 by default), which published nothing except
# FAKE_LIVE ("<run id> [attempt that published]"; a later attempt is waiting). The first FAKE_FAILURES reads of FAKE_FAIL
# (history or jobs) fail. Each read is a line of $calls. No call reaches the GitHub API and nothing sleeps.
calls="$(mktemp)"
trap 'rm -f "$calls"' EXIT
export calls
sleep() { echo "sleep $1" >> "$calls"; }
gh() {
  local kind='' page=1 live attempt
  read -r live attempt <<< "${FAKE_LIVE:-0}"
  case "$2" in
    */runs\?branch=develop*) kind=history ;;
    */jobs\?*) kind=jobs ;;
  esac
  if [ -n "$kind" ]; then
    echo "$kind" >> "$calls"
    if [ "${FAKE_FAIL:-}" = "$kind" ] && [ "$(grep -c "^$kind$" "$calls")" -le "${FAKE_FAILURES:-0}" ]; then return 1; fi
  fi
  case "$2" in
    repos/owner/repo/git/ref/heads/develop)
      [ -n "${FAKE_TIP:-}" ] || return 1
      printf '{"object":{"sha":"%s"}}' "$FAKE_TIP"
      ;;
    repos/owner/repo/actions/workflows/deploy.yml/runs\?head_sha="${FAKE_TIP:-}"\&event=push\&branch=develop*)
      [ -n "${FAKE_TIP_RUNS+x}" ] || return 1
      jq -n --argjson ids "[$FAKE_TIP_RUNS]" '{workflow_runs: [$ids[] | {id: .}]}'
      ;;
    repos/owner/repo/actions/workflows/deploy.yml/runs\?branch=develop*)
      [[ "$2" =~ \&page=([0-9]+) ]] && page="${BASH_REMATCH[1]}"
      jq -n --argjson run "$CURRENT_RUN_ID" --argjson newer "${FAKE_NEWER:-1}" --argjson live "$live" \
        --argjson attempt "${attempt:-1}" --argjson age "${FAKE_AGE:-0}" --argjson page "$page" '
        def at($ago): now - $ago | floor | todateiso8601;
        [range($run + $newer; $run; -1) | if . == $live
            then {id: ., status: (if $attempt < 2 then "completed" else "queued" end), run_attempt: $attempt, updated_at: at(5000)}
            else {id: ., status: "pending", run_attempt: 1, updated_at: at(0)} end]
        + [{id: $run, status: "in_progress", run_attempt: 2, updated_at: at(0)},
           {id: 40, status: "completed", run_attempt: 1, updated_at: at($age)}]
        | {total_count: length, workflow_runs: .[($page - 1) * 100:$page * 100]}'
      ;;
    repos/owner/repo/actions/runs/40/jobs*)
      jq -n --argjson age "${FAKE_AGE:-0}" '{jobs: [{name: "deploy", conclusion: "success", completed_at: (now - $age | floor | todateiso8601)}]}'
      ;;
    repos/owner/repo/actions/runs/"$live"/jobs*)
      if [ "${attempt:-1}" -ge 2 ] && [[ "$2" != *filter=all* ]]; then echo '{"jobs":[]}'; return; fi
      jq -n '{jobs: [{name: "deploy", conclusion: "success", completed_at: (now - 5000 | floor | todateiso8601)}]}'
      ;;
    *) return 1 ;;
  esac
}
export -f gh sleep
export GH_REPO=owner/repo GH_BRANCH=develop CURRENT_RUN_ID=50
export HEAD_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
newer=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

# Espelho da triagem do grupo de concorrência do deploy.yml: o push entra na fila da produção quando o assunto
# tem o prefixo `chore: release ` (sem distinguir maiúsculas de minúsculas) ou quando o modo é continuous.
queue_of() {
  local message="${1,,}" mode="${2:-release}"
  if [ "$mode" = continuous ]; then
    echo true
    return
  fi
  case "$message" in
    'chore: release '*) echo true ;;
    *) echo false ;;
  esac
}

# check <esperado publish> <esperado release_commit> <evento> <mensagem> <descrição> [modo]
# The mode goes to the gate as given: '' sets DEPLOY_MODE empty and <unset> removes it, so the gate's own fallback is tested.
check() {
  local expected="$1" expected_commit="$2" event="$3" message="$4" label="$5" mode="${6-release}" output actual actual_commit
  local mode_env=(DEPLOY_MODE="$mode") status=0
  [ "$mode" = '<unset>' ] && mode_env=(-u DEPLOY_MODE)
  total=$((total + 1))
  output="$(env -u GITHUB_OUTPUT "${mode_env[@]}" EVENT_NAME="$event" HEAD_MESSAGE="$message" \
    PRODUCTION_QUEUE="$(queue_of "$message" "${mode/<unset>/}")" bash "$gate" 2> /dev/null)" || status=$?
  actual="$(printf '%s\n' "$output" | sed -n 's/^publish=//p' | tail -n1)"
  actual_commit="$(printf '%s\n' "$output" | sed -n 's/^release_commit=//p' | tail -n1)"
  # The workflow fails the job on a non-zero exit, so a right answer with an error is still a failure.
  if [ "$status" -eq 0 ] && [ "$actual" = "$expected" ] && [ "$actual_commit" = "$expected_commit" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado publish=$expected release_commit=$expected_commit, veio publish=${actual:-<vazio>} release_commit=${actual_commit:-<vazio>} (exit $status)"
    failures=$((failures + 1))
  fi
}

# Publicam (modo release, o padrão)
check true true push 'chore: release 0.78.4' 'release patch'
check true true push 'chore: release 1.0.0' 'release major'
check true true push 'chore: release 10.20.300' 'release com vários dígitos'
check true true push $'chore: release 0.79.0\n\nCorpo qualquer.' 'release com corpo'
check true true push $'chore: release 0.79.0\n\nreviewed-by: someone' 'release com hífen no corpo'
check true true push $'chore: release 0.79.0\r\n\r\nCorpo com CRLF e versão 0.79.0+build.7.' 'release com CRLF e sinal de mais no corpo'
check true true workflow_dispatch '' 'execução manual sem mensagem'
check true true workflow_dispatch 'fix(web): qualquer coisa' 'execução manual com commit comum'

# Não publicam (modo release)
check false false push 'fix(web): stabilize browser scenarios' 'commit comum'
check false false push 'chore: release 0.78.4-rc.1' 'versão com sufixo de pré-release'
check false false push 'chore: release 0.78.4+build.7' 'versão com metadados de build'
check false false push 'Chore: Release 0.78.4' 'assunto com maiúsculas'
check false false push 'chore: release 0.78' 'versão incompleta'
check false false push 'chore: release v0.78.4' 'versão com prefixo v'
check false false push 'chore: release 0.78.4 ' 'espaço no fim do assunto'
check false false push 'chore: release 0.78.4 extra' 'texto depois da versão'
check false false push ' chore: release 0.78.4' 'espaço no começo do assunto'
check false false push 'chore(web): release 0.78.4' 'tipo com escopo'
check false false push 'chore: releases 0.78.4' 'palavra diferente'
check false false push 'chore:  release 0.78.4' 'dois espaços'
check false false push 'Merge pull request #1 from n33miaz/develop' 'merge commit padrão'
check false false push $'fix(api): something\n\nchore: release 0.78.4' 'release só no corpo'
check false false push '' 'push sem mensagem'
check false false pull_request 'chore: release 0.78.4' 'outro evento'

# Modo continuous: todo push publica; só o assunto de release exato é release_commit
check true false push 'fix(web): stabilize browser scenarios' 'continuous: commit comum' continuous
check true true push 'chore: release 0.79.0' 'continuous: release continua sendo release' continuous
check true false push 'chore: release 0.79.0-rc.1' 'continuous: release com sufixo vira dev' continuous
check true false push $'fix(api): algo\n\nchore: release 0.79.0' 'continuous: release só no corpo vira dev' continuous
check true false push '' 'continuous: push sem mensagem' continuous
check true true workflow_dispatch '' 'continuous: execução manual' continuous
check false false pull_request 'fix(web): algo' 'continuous: outro evento não publica' continuous
# Modo vazio equivale a release (a variável do repositório pode não existir)
check true true push 'chore: release 0.78.4' 'modo vazio: release publica' ''
check false false push 'fix(web): algo' 'modo vazio: commit comum não publica' ''
check true true push 'chore: release 0.78.4' 'modo ausente: release publica' '<unset>'
check false false push 'fix(web): algo' 'modo ausente: commit comum não publica' '<unset>'

# Superseded pushes: a continuous push that is no longer the tip stops green when the tip has a newer Deploy run.
export FAKE_TIP="$newer" FAKE_TIP_RUNS=51
check false false push 'fix(web): algo' 'superseded: a continuous push that is not the tip stops green' continuous
check false false push 'chore: release 0.79.0-rc.1' 'superseded: a subject that is not an exact release is a common push' continuous
check true true push 'chore: release 0.79.0' 'superseded: a release is never dropped' continuous
check true true push 'chore: release 0.79.0' 'superseded: a release in release mode is never dropped' release
check true true workflow_dispatch '' 'superseded: a manual run and the alert drill are never dropped' continuous
SKIP_SUPERSEDED=off check true false push 'fix(web): algo' 'superseded: SKIP_SUPERSEDED=off deploys each push' continuous
SKIP_SUPERSEDED=nope check true false push 'fix(web): algo' 'superseded: an invalid SKIP_SUPERSEDED deploys' continuous
SKIP_SUPERSEDED='' check false false push 'fix(web): algo' 'superseded: an empty SKIP_SUPERSEDED is on' continuous
CURRENT_RUN_ID='' GITHUB_RUN_ID='' check true false push 'fix(web): algo' 'superseded: without the run id the push deploys' continuous
FAKE_TIP_RUNS='' check true false push 'fix(web): algo' 'superseded: a tip without a Deploy run ([skip ci]) does not hold this one' continuous
FAKE_TIP_RUNS=49 check true false push 'fix(web): algo' 'superseded: an older run of the tip commit does not count' continuous
FAKE_TIP="$HEAD_SHA" check true false push 'fix(web): algo' 'superseded: the tip itself deploys' continuous
FAKE_TIP='' check true false push 'fix(web): algo' 'superseded: an unreadable tip deploys' continuous
FAKE_TIP=null check true false push 'fix(web): algo' 'superseded: an unexpected tip deploys' continuous
unset FAKE_TIP_RUNS
check true false push 'fix(web): algo' 'superseded: an unreadable run list deploys' continuous

# The order of the publications: a superseded push with an old last publication publishes only when no newer run has.
# ordered <publish> <reads, in order> <text of the log or ''> <label>
ordered() {
  local expected="$1" reads="$2" text="$3" label="$4" output actual made
  total=$((total + 1))
  : > "$calls"
  output="$(env -u GITHUB_OUTPUT EVENT_NAME=push HEAD_MESSAGE='fix(web): algo' DEPLOY_MODE=continuous PRODUCTION_QUEUE=true \
    bash "$gate" 2>&1)" || output="exit $?: $output"
  actual="$(printf '%s\n' "$output" | sed -n 's/^publish=//p')"
  made="$(paste -sd' ' "$calls")"
  if [ "$actual" = "$expected" ] && [ "$made" = "$reads" ] && [[ "$output" = *"$text"* ]]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: expected publish=$expected with '$reads' and '$text', got publish=${actual:-<empty>} with '$made'"
    printf '%s\n' "$output" | sed 's/^/       /'
    failures=$((failures + 1))
  fi
}
export FAKE_TIP="$newer" FAKE_TIP_RUNS=51 FAKE_AGE=5400
held='::warning::it could not be proved that no newer run has published'
ordered true 'history' 'DEPLOY_MAX_STALE_MINUTES' 'order: no newer publication and an old last one publishes, with one page'
FAKE_FAIL=history FAKE_FAILURES=1 ordered true 'history sleep 5 history' '' 'order: a run list that fails once is read again'
FAKE_FAIL=history FAKE_FAILURES=2 ordered false 'history sleep 5 history' "$held" 'order: a run list that fails twice does not publish'
FAKE_LIVE=51 FAKE_FAIL=jobs FAKE_FAILURES=1 ordered false 'history jobs sleep 5 jobs' 'no longer the tip' 'order: the jobs of a run that fail once are read again'
FAKE_LIVE=51 FAKE_FAIL=jobs FAKE_FAILURES=2 ordered false 'history jobs sleep 5 jobs' "$held" 'order: the jobs of a run that fail twice do not publish'
FAKE_NEWER=150 FAKE_LIVE=60 ordered false 'history history jobs' 'no longer the tip' 'order: a newer publication on the second page holds this push'
FAKE_NEWER=150 FAKE_LIVE=160 ordered false 'history jobs' 'no longer the tip' 'order: a newer publication on the first page needs no other page'
FAKE_NEWER=150 ordered true 'history history' '' 'order: no newer publication in two pages publishes'
FAKE_NEWER=299 ordered true 'history history history' '' 'order: this run at the end of the last page still settles the order'
FAKE_NEWER=300 ordered false 'history history history' "$held" 'order: more newer runs than the limit of pages does not publish'
FAKE_LIVE='51 2' ordered false 'history jobs' 'no longer the tip' 'order: a newer run that published and is being run again counts'
unset FAKE_TIP FAKE_TIP_RUNS FAKE_AGE

# fails <mensagem> <fila> <descrição> [modo]: no push, o gate termina com erro (o notify avisa) em vez de responder publish
fails() {
  local message="$1" queue="$2" label="$3" mode="${4:-release}"
  total=$((total + 1))
  if env -u GITHUB_OUTPUT EVENT_NAME=push HEAD_MESSAGE="$message" DEPLOY_MODE="$mode" PRODUCTION_QUEUE="$queue" \
    bash "$gate" > /dev/null 2>&1; then
    echo "FAIL - $label: o gate terminou com sucesso"
    failures=$((failures + 1))
  else
    echo "ok   - $label"
  fi
}

fails 'chore: release 0.78.4' false 'release fora da fila da produção'
fails 'chore: release 0.78.4' '' 'push sem PRODUCTION_QUEUE'
fails 'chore: release 0.78.4' 'sim' 'PRODUCTION_QUEUE inválida'
fails 'fix(web): algo' false 'continuous fora da fila da produção' continuous
fails 'fix(web): algo' '' 'continuous sem PRODUCTION_QUEUE' continuous
fails 'fix(web): algo' 'sim' 'continuous com PRODUCTION_QUEUE inválida' continuous

# DEPLOY_MODE inválido é erro de configuração: o gate falha em vez de escolher um modo
total=$((total + 1))
if env -u GITHUB_OUTPUT EVENT_NAME=push HEAD_MESSAGE='chore: release 0.78.4' DEPLOY_MODE='Continuo' PRODUCTION_QUEUE=true \
  bash "$gate" > /dev/null 2>&1; then
  echo "FAIL - DEPLOY_MODE inválido falha: o gate terminou com sucesso"
  failures=$((failures + 1))
else
  echo "ok   - DEPLOY_MODE inválido falha"
fi

# Evento vazio é erro de ligação no workflow: o gate falha em vez de responder publish=false
total=$((total + 1))
if env -u GITHUB_OUTPUT EVENT_NAME='' HEAD_MESSAGE='chore: release 0.78.4' bash "$gate" > /dev/null 2>&1; then
  echo "FAIL - evento vazio falha: o gate terminou com sucesso"
  failures=$((failures + 1))
else
  echo "ok   - evento vazio falha"
fi

# Grava em GITHUB_OUTPUT quando existe
total=$((total + 1))
out_file="$(mktemp)"
GITHUB_OUTPUT="$out_file" EVENT_NAME=push HEAD_MESSAGE='chore: release 1.2.3' PRODUCTION_QUEUE=true bash "$gate" > /dev/null
if [ "$(cat "$out_file")" = "publish=true
release_commit=true" ]; then
  echo "ok   - grava publish e release_commit no GITHUB_OUTPUT"
else
  echo "FAIL - grava publish e release_commit no GITHUB_OUTPUT: veio '$(cat "$out_file")'"
  failures=$((failures + 1))
fi
rm -f "$out_file"

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
