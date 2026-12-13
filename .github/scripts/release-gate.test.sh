#!/usr/bin/env bash
# Casos do gate do Deploy (release-gate.sh): o que publica e o que não publica, nos modos release e continuous.
# Uso: bash .github/scripts/release-gate.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
gate="$here/release-gate.sh"
failures=0
total=0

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
