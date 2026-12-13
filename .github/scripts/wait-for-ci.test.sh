#!/usr/bin/env bash
# Casos do wait-for-ci.sh: a espera do ci-ok antes do deploy contínuo.
# Usa um gh de mentira: nenhuma chamada real é feita à API do GitHub.
# Uso: bash .github/scripts/wait-for-ci.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/wait-for-ci.sh"
failures=0
total=0

work="$(mktemp -d)"
# Só os arquivos que este teste cria; a pasta sai vazia, sem exclusão recursiva.
trap 'rm -f "$work/states" "$work/states.rest" "$work/states.cur" "$work/log" "$work/stdout"; rmdir "$work"' EXIT

# O gh de mentira é uma função exportada: tem precedência sobre o gh do PATH no bash que roda o script. Ele registra
# cada chamada em FAKE_LOG. A cada consulta de execuções (actions/workflows/.../runs) consome a próxima linha de
# FAKE_STATES: `NORUN` devolve nenhuma execução do ci.yml de push; qualquer outra linha é a resposta de jobs da
# execução 10, devolvida na consulta seguinte (actions/runs/10/jobs). Sem linhas, falha como uma API fora do ar.
# A API de check-runs por commit (o caminho antigo) devolve sempre um ci-ok verde de uma execução de PR: o script
# não pode confiar nela.
gh() {
  echo "$*" >> "$FAKE_LOG"
  case "$2" in
    repos/*/actions/workflows/*/runs\?*)
      [ -s "$FAKE_STATES" ] || return 1
      head -n1 "$FAKE_STATES" > "$FAKE_STATES.cur"
      tail -n +2 "$FAKE_STATES" > "$FAKE_STATES.rest"
      mv "$FAKE_STATES.rest" "$FAKE_STATES"
      if [ "$(cat "$FAKE_STATES.cur")" = NORUN ]; then
        echo '{"total_count":0,"workflow_runs":[]}'
      else
        echo '{"total_count":2,"workflow_runs":[{"id":9,"status":"completed"},{"id":10,"status":"in_progress"}]}'
      fi
      ;;
    repos/*/actions/runs/10/jobs\?*)
      cat "$FAKE_STATES.cur"
      ;;
    repos/*/commits/*/check-runs*)
      echo '{"total_count":1,"check_runs":[{"id":99,"name":"ci-ok","status":"completed","conclusion":"success"}]}'
      ;;
    *) echo "chamada inesperada: $*" >&2; return 1 ;;
  esac
}
export -f gh

# JSON de uma resposta da API de jobs de uma execução
job() { printf '{"total_count":1,"jobs":[{"id":%s,"name":"ci-ok","status":"%s","conclusion":%s}]}' "$1" "$2" "$3"; }
pending='NORUN'
queued="$(job 1 queued null)"
in_progress="$(job 1 in_progress null)"
no_job='{"total_count":1,"jobs":[{"id":3,"name":"api","status":"completed","conclusion":"success"}]}'
success="$(job 1 completed '"success"')"
failure="$(job 1 completed '"failure"')"
cancelled="$(job 1 completed '"cancelled"')"
rerun_success='{"total_count":2,"jobs":[{"id":1,"name":"ci-ok","status":"completed","conclusion":"failure"},{"id":2,"name":"ci-ok","status":"completed","conclusion":"success"}]}'

# run <timeout_min>: roda o script com a fila de estados atual e guarda o código de saída em `status`
run() {
  : > "$work/log"
  status=0
  FAKE_LOG="$work/log" FAKE_STATES="$work/states" GH_REPO=owner/repo HEAD_SHA=abc123def456 GH_BRANCH=develop \
    POLL_SECONDS=0 TIMEOUT_MINUTES="$1" bash "$script" > "$work/stdout" 2>&1 || status=$?
}

# expect <descrição> <esperado 0|1> <timeout_min> <estados...>
expect() {
  local label="$1" expected="$2" timeout="$3"
  shift 3
  total=$((total + 1))
  printf '' > "$work/states"
  for state in "$@"; do
    printf '%s\n' "$state" >> "$work/states"
  done
  run "$timeout"
  if [ "$status" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado saída $expected, veio $status"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}

expect 'verde de primeira' 0 1 "$success"
expect 'espera pending, queued e in_progress até o verde' 0 1 "$pending" "$queued" "$in_progress" "$success"
expect 're-run verde depois de vermelho vale o verde mais recente' 0 1 "$rerun_success"
expect 'só um ci-ok de pull request no commit (sem execução de push) não libera' 1 0 "$pending" "$pending"
expect 'execução de push sem o job ci-ok ainda não libera' 1 0 "$no_job"
expect 'vermelho encerra com erro' 1 1 "$in_progress" "$failure"
expect 'cancelado encerra com erro' 1 1 "$cancelled"
expect 'check que não aparece estoura o prazo' 1 0 "$pending" "$pending"
expect 'API fora do ar estoura o prazo' 1 0
expect 'estados esgotados antes do verde estouram o prazo' 1 0 "$in_progress"

# A consulta é presa ao ci.yml, ao evento push, à branch de produção e ao commit
total=$((total + 1))
printf '%s\n' "$success" > "$work/states"
run 1
if [ "$status" = 0 ] && grep -q 'actions/workflows/ci.yml/runs?' "$work/log" && grep -q 'event=push' "$work/log" \
  && grep -q 'branch=develop' "$work/log" && grep -q 'head_sha=abc123def456' "$work/log"; then
  echo "ok   - consulta presa a ci.yml, push, branch e commit"
else
  echo "FAIL - consulta presa a ci.yml, push, branch e commit"
  sed 's/^/       /' "$work/log"
  failures=$((failures + 1))
fi

# stdout do caso vermelho traz a linha de erro
total=$((total + 1))
printf '%s\n' "$failure" > "$work/states"
run 1
if grep -q '::error::' "$work/stdout"; then
  echo "ok   - caso vermelho imprime ::error::"
else
  echo "FAIL - caso vermelho imprime ::error::"
  failures=$((failures + 1))
fi

# Sem HEAD_SHA nem GITHUB_SHA o script falha sem consultar a API
total=$((total + 1))
printf '%s\n' "$success" > "$work/states"
: > "$work/log"
status=0
env -u HEAD_SHA -u GITHUB_SHA FAKE_LOG="$work/log" FAKE_STATES="$work/states" GH_REPO=owner/repo GH_BRANCH=develop \
  POLL_SECONDS=0 TIMEOUT_MINUTES=1 bash "$script" > "$work/stdout" 2>&1 || status=$?
if [ "$status" = 1 ] && [ ! -s "$work/log" ]; then
  echo "ok   - sem SHA falha antes de consultar"
else
  echo "FAIL - sem SHA falha antes de consultar (saída $status)"
  failures=$((failures + 1))
fi

# TIMEOUT_MINUTES inválido falha
total=$((total + 1))
printf '%s\n' "$success" > "$work/states"
status=0
FAKE_LOG="$work/log" FAKE_STATES="$work/states" GH_REPO=owner/repo HEAD_SHA=abc123def456 \
  POLL_SECONDS=0 TIMEOUT_MINUTES=dez bash "$script" > "$work/stdout" 2>&1 || status=$?
if [ "$status" = 1 ]; then
  echo "ok   - TIMEOUT_MINUTES inválido falha"
else
  echo "FAIL - TIMEOUT_MINUTES inválido falha (saída $status)"
  failures=$((failures + 1))
fi

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
