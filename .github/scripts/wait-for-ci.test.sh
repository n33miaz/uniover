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
        echo '{"total_count":2,"workflow_runs":[{"id":9,"status":"completed"},{"id":10,'"${FAKE_RUN10:-\"status\":\"in_progress\"}"'}]}'
      fi
      ;;
    repos/*/actions/runs/10/jobs\?*)
      cat "$FAKE_STATES.cur"
      ;;
    repos/*/commits/*/check-runs*)
      echo '{"total_count":1,"check_runs":[{"id":99,"name":"ci-ok","status":"completed","conclusion":"success"}]}'
      ;;
    # Tree reuse: FAKE_TREE is the tree of HEAD_SHA (empty = API error), FAKE_ARTIFACTS the artifact search (empty =
    # API error), FAKE_RUN20 and FAKE_JOBS20 the run 20 that uploaded the artifact and its jobs.
    # The tree of the head commit of run 20 (FAKE_RUN_TREE); empty = API error.
    repos/*/git/commits/aaa)
      [ -n "${FAKE_RUN_TREE:-}" ] || return 1
      printf '{"sha":"aaa","tree":{"sha":"%s"}}\n' "$FAKE_RUN_TREE"
      ;;
    repos/*/git/commits/*)
      [ -n "${FAKE_TREE:-}" ] || return 1
      printf '{"sha":"%s","tree":{"sha":"%s"}}\n' "${2##*/}" "$FAKE_TREE"
      ;;
    repos/*/actions/artifacts\?*)
      [ -n "${FAKE_ARTIFACTS:-}" ] || return 1
      printf '%s\n' "$FAKE_ARTIFACTS"
      ;;
    repos/*/git/ref/heads/develop)
      [ -n "${FAKE_TIP:-}" ] || return 1
      printf '{"object":{"sha":"%s"}}' "$FAKE_TIP"
      ;;
    repos/*/actions/runs/20/jobs\?*) printf '%s\n' "${FAKE_JOBS20:-}" ;;
    repos/*/actions/runs/20) printf '%s\n' "${FAKE_RUN20:-}" ;;
    # The workflow file blob at HEAD_SHA (FAKE_BLOB_HEAD) and at the head commit of run 20 (FAKE_BLOB_RUN); empty =
    # API error.
    repos/*/contents/*\?ref=abc123def456 | repos/*/contents/*\?ref=4444*)
      [ -n "${FAKE_BLOB_HEAD:-}" ] || return 1
      printf '{"type":"file","sha":"%s"}\n' "$FAKE_BLOB_HEAD"
      ;;
    repos/*/contents/*\?ref=aaa)
      [ -n "${FAKE_BLOB_RUN:-}" ] || return 1
      printf '{"type":"file","sha":"%s"}\n' "$FAKE_BLOB_RUN"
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

# Tree reuse. Defaults describe a valid proof: a same-repo ci.yml pull request run (20) whose latest ci-ok is green
# uploaded the artifact of the tree of HEAD_SHA. Each case changes one piece; `reuse <label> <expected> <states...>`.
tree_sha=1111111111111111111111111111111111111111
artifact() { printf '{"total_count":1,"artifacts":[{"id":7,"name":"ci-ok-tree-%s","expired":%s,"workflow_run":{"id":20,"repository_id":1,"head_repository_id":%s,"head_sha":"aaa"}}]}' "$tree_sha" "$1" "$2"; }
pr_run() { printf '{"id":20,"event":"pull_request","head_sha":"aaa","path":"%s","repository":{"full_name":"owner/repo"},"head_repository":{"full_name":"%s"}}' "$1" "$2"; }
ci_blob=2222222222222222222222222222222222222222
reuse() {
  local label="$1" expected="$2"
  shift 2
  total=$((total + 1))
  printf '' > "$work/states"
  for state in "$@"; do
    printf '%s\n' "$state" >> "$work/states"
  done
  : > "$work/log"
  status=0
  FAKE_TREE="${R_TREE-$tree_sha}" FAKE_RUN_TREE="${R_RUN_TREE-$tree_sha}" FAKE_ARTIFACTS="${R_ARTIFACTS-$(artifact false 1)}" \
    FAKE_RUN20="${R_RUN-$(pr_run .github/workflows/ci.yml owner/repo)}" FAKE_JOBS20="${R_JOBS-$success}" \
    FAKE_BLOB_HEAD="${R_BLOB_HEAD-$ci_blob}" FAKE_BLOB_RUN="${R_BLOB_RUN-$ci_blob}" \
    FAKE_LOG="$work/log" FAKE_STATES="$work/states" GH_REPO=owner/repo HEAD_SHA=abc123def456 GH_BRANCH=develop \
    POLL_SECONDS=0 TIMEOUT_MINUTES=0 REUSE_TREE="${R_REUSE-on}" bash "$script" > "$work/stdout" 2>&1 || status=$?
  if [ "$status" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado saída $expected, veio $status"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}

reuse 'reuse: same tree green in a same-repo ci.yml run releases before the push run ends' 0 "$pending"
reuse 'reuse: also while the push run is in progress' 0 "$in_progress"
total=$((total + 1))
if grep -q "artifacts?name=ci-ok-tree-$tree_sha" "$work/log" && grep -q '::notice::' "$work/stdout"; then
  echo "ok   - reuse: looks up the artifact of the tree of HEAD_SHA and says which run it reused"
else
  echo "FAIL - reuse: looks up the artifact of the tree of HEAD_SHA and says which run it reused"
  sed 's/^/       /' "$work/log"
  failures=$((failures + 1))
fi
reuse 'reuse: a push run that completed red wins over the green tree' 1 "$failure"
R_REUSE=off reuse 'reuse: REUSE_TREE=off ignores the tested tree' 1 "$pending"
R_ARTIFACTS='{"total_count":0,"artifacts":[]}' reuse 'reuse: no artifact for the tree keeps waiting' 1 "$pending"
R_ARTIFACTS="$(artifact true 1)" reuse 'reuse: an expired artifact does not count' 1 "$pending"
R_ARTIFACTS="$(artifact false 2)" reuse 'reuse: an artifact from a fork run does not count' 1 "$pending"
R_RUN="$(pr_run .github/workflows/ci.yml someone/fork)" reuse 'reuse: a run whose head repository is a fork does not count' 1 "$pending"
R_RUN="$(pr_run .github/workflows/other.yml owner/repo)" reuse 'reuse: an artifact from another workflow does not count' 1 "$pending"
R_JOBS="$rerun_success" reuse 'reuse: the latest ci-ok attempt of that run decides (green after red)' 0 "$pending"
R_JOBS='{"total_count":2,"jobs":[{"id":1,"name":"ci-ok","status":"completed","conclusion":"success"},{"id":2,"name":"ci-ok","status":"completed","conclusion":"failure"}]}' \
  reuse 'reuse: a red latest ci-ok attempt of that run does not count' 1 "$pending"
R_BLOB_RUN=3333333333333333333333333333333333333333 \
  reuse 'reuse: a run whose ci.yml differs from the one at HEAD_SHA does not count' 1 "$pending"
total=$((total + 1))
if grep -q 'contents/.github/workflows/ci.yml?ref=aaa' "$work/log" && grep -q 'contents/.github/workflows/ci.yml?ref=abc123def456' "$work/log"; then
  echo "ok   - reuse: compares the ci.yml of the run's head commit with the one at HEAD_SHA"
else
  echo "FAIL - reuse: compares the ci.yml of the run's head commit with the one at HEAD_SHA"
  sed 's/^/       /' "$work/log"
  failures=$((failures + 1))
fi
R_RUN_TREE=3333333333333333333333333333333333333333 \
  reuse 'reuse: a run whose head commit has another tree is no proof' 1 "$pending"
R_RUN_TREE='' reuse 'reuse: an unreadable head commit of the run is no proof' 1 "$pending"
R_BLOB_RUN='' reuse "reuse: an unreadable ci.yml of the run does not count" 1 "$pending"
R_BLOB_HEAD='' reuse 'reuse: an unreadable ci.yml at HEAD_SHA does not count' 1 "$pending"
R_RUN='{"id":20,"event":"pull_request","path":".github/workflows/ci.yml","repository":{"full_name":"owner/repo"},"head_repository":{"full_name":"owner/repo"}}' \
  reuse 'reuse: a run without head_sha does not count' 1 "$pending"
R_TREE='' reuse 'reuse: unreadable tree keeps waiting for the push run' 1 "$pending"
R_ARTIFACTS='' reuse 'reuse: artifact search error keeps waiting' 1 "$pending"
reuse 'reuse: an API error on the push run never reuses' 1

# WAIT_CI=off: one query of the push run, no waiting. Only a ci-ok that already completed red stops the deploy.
# no_wait <label> <expected exit> <expected annotation or -> <WAIT_CI> <states...>; it also checks that the push run was
# queried exactly once and that no tree proof was looked up.
no_wait() {
  local label="$1" expected="$2" annotation="$3" wait_ci="$4" queries
  shift 4
  total=$((total + 1))
  printf '' > "$work/states"
  for state in "$@"; do
    printf '%s\n' "$state" >> "$work/states"
  done
  : > "$work/log"
  status=0
  FAKE_TREE="$tree_sha" FAKE_ARTIFACTS='' FAKE_LOG="$work/log" FAKE_STATES="$work/states" GH_REPO=owner/repo \
    HEAD_SHA=abc123def456 GH_BRANCH=develop POLL_SECONDS=0 TIMEOUT_MINUTES=0 WAIT_CI="$wait_ci" \
    bash "$script" > "$work/stdout" 2>&1 || status=$?
  queries=$(grep -c 'actions/workflows/ci.yml/runs?' "$work/log" || true)
  if [ "$status" = "$expected" ] && [ "$queries" = 1 ] && ! grep -q 'git/commits/' "$work/log" \
    && { [ "$annotation" = - ] || grep -q "^::$annotation::" "$work/stdout"; }; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: expected exit $expected, got $status after $queries push run queries"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}

no_wait 'no wait: a commit without a push run yet is released at once' 0 notice off "$pending" "$failure"
no_wait 'no wait: a queued ci-ok is released at once' 0 notice off "$queued" "$failure"
no_wait 'no wait: an in-progress ci-ok is released at once' 0 notice off "$in_progress" "$failure"
no_wait 'no wait: a push run without the ci-ok job yet is released at once' 0 notice off "$no_job" "$failure"
no_wait 'no wait: a green ci-ok is released' 0 - off "$success"
no_wait 'no wait: a ci-ok that completed red fails' 1 error off "$failure" "$success"
no_wait 'no wait: a cancelled ci-ok fails' 1 error off "$cancelled" "$success"
no_wait 'no wait: an API error on the runs query is released with a warning' 0 warning off
no_wait 'no wait: an unreadable jobs answer is released with a warning' 0 warning off 'not json'

# A push run cancelled by a newer commit: ci-ok is red, but the run ended `cancelled`, no other job failed and the branch
# tip moved. superseded <label> <expected exit> <superseded output: yes or no> <states...>, with S_ON (ON_SUPERSEDED),
# S_WAIT (WAIT_CI), S_RUN (status and conclusion of the run), S_TIP (branch tip) and S_ARTIFACTS (tree proof).
replaced='{"jobs":[{"id":1,"name":"web","status":"completed","conclusion":"cancelled"},{"id":2,"name":"ci-ok","status":"completed","conclusion":"failure"}]}'
broken='{"jobs":[{"id":1,"name":"web","status":"completed","conclusion":"failure"},{"id":3,"name":"api","status":"completed","conclusion":"cancelled"},{"id":2,"name":"ci-ok","status":"completed","conclusion":"failure"}]}'
run_cancelled='"status":"completed","conclusion":"cancelled"'
new_tip=4444444444444444444444444444444444444444
superseded() {
  local label="$1" expected="$2" output="$3" got=no
  shift 3
  total=$((total + 1))
  printf '' > "$work/states"
  for state in "$@"; do
    printf '%s\n' "$state" >> "$work/states"
  done
  : > "$work/log"
  status=0
  # Without GITHUB_OUTPUT the script prints the output line, which keeps this test to the files it already cleans.
  (
    unset GITHUB_OUTPUT
    FAKE_TIP="${S_TIP-$new_tip}" FAKE_RUN10="${S_RUN-$run_cancelled}" ON_SUPERSEDED="${S_ON-stop}" WAIT_CI="${S_WAIT-on}" \
      FAKE_TREE="$tree_sha" FAKE_RUN_TREE="$tree_sha" FAKE_ARTIFACTS="${S_ARTIFACTS-}" FAKE_RUN20="$(pr_run .github/workflows/ci.yml owner/repo)" \
      FAKE_JOBS20="$success" FAKE_BLOB_HEAD="$ci_blob" FAKE_BLOB_RUN="$ci_blob" FAKE_LOG="$work/log" \
      FAKE_STATES="$work/states" GH_REPO=owner/repo HEAD_SHA="${S_SHA-abc123def456}" GH_BRANCH=develop POLL_SECONDS=0 \
      TIMEOUT_MINUTES=0 bash "$script"
  ) > "$work/stdout" 2>&1 || status=$?
  ! grep -q '^superseded=true' "$work/stdout" || got=yes
  if [ "$status" = "$expected" ] && [ "$got" = "$output" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: expected exit $expected and superseded $output, got $status and $got"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}

superseded 'superseded: stop ends green and says so' 0 yes "$replaced"
superseded 'superseded: a run cancelled before ci-ok existed stops too' 0 yes '{"jobs":[]}'
S_ON=go superseded 'superseded: go releases a deploy that already had the proof' 0 no "$replaced"
S_ARTIFACTS="$(artifact false 1)" superseded 'superseded: a tested tree still releases the deploy' 0 no "$replaced"
S_ON=fail superseded 'superseded: fail keeps it red (release)' 1 no "$replaced"
S_ON='' superseded 'superseded: without ON_SUPERSEDED it stays red' 1 no "$replaced"
superseded 'superseded: a job that failed before the cancellation keeps it red' 1 no "$broken"
S_SHA="$new_tip" superseded 'superseded: a cancelled run of the branch tip stays red' 1 no "$replaced"
S_TIP='' superseded 'superseded: an unreadable tip keeps it red' 1 no "$replaced"
S_RUN='"status":"completed","conclusion":"failure"' superseded 'superseded: a run that ended red stays red' 1 no "$replaced"
superseded 'superseded: a green ci-ok is just green' 0 no "$success"
S_WAIT=off superseded 'superseded: WAIT_CI=off goes on' 0 no "$replaced"
S_WAIT=off superseded 'superseded: WAIT_CI=off still stops on a red job' 1 no "$broken"
S_WAIT=off S_ON=fail superseded 'superseded: WAIT_CI=off keeps a release red' 1 no "$replaced"
S_RUN='"status":"in_progress"' superseded 'superseded: a red ci-ok of a run that has not ended is judged after a few queries' 1 no \
  "$replaced" "$replaced" "$replaced" "$replaced" "$replaced" "$replaced" "$replaced"
S_ON=maybe superseded 'superseded: an invalid ON_SUPERSEDED fails' 1 no "$success"

# A run replaced while it waited ends `cancelled` with no job at all, so ci-ok never appears.
never_ran='{"total_count":0,"jobs":[]}'
superseded 'replaced while waiting: stop ends green and says so' 0 yes "$never_ran"
S_ON=go superseded 'replaced while waiting: go goes on' 0 no "$never_ran"
# TIMEOUT_MINUTES=0 also exits 1 on a timeout, so these check that the run itself was reported as cancelled.
cancelled_at_once() {
  superseded "$1" 1 no "$never_ran"
  total=$((total + 1))
  if grep -q "^::error::.*'cancelled'" "$work/stdout"; then
    echo "ok   - $1, without waiting for the timeout"
  else
    echo "FAIL - $1, without waiting for the timeout"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}
S_ON=fail cancelled_at_once 'replaced while waiting: fail is red'
S_ON=fail S_WAIT=off cancelled_at_once 'replaced while waiting: fail is red with WAIT_CI=off'
S_ON=fail S_TIP='' cancelled_at_once 'cancelled with no job: fail is red whatever the tip is'
S_TIP='' superseded 'replaced while waiting: stop with an unreadable tip does not go on' 1 no "$never_ran"

# A push run that ended without success and without a ci-ok job is red: a tested tree does not override it. It checks the
# conclusion in the error line too, because TIMEOUT_MINUTES=0 also exits 1 on a timeout.
ended_red() {
  local label="$1" conclusion="$2" jobs="$3"
  S_ARTIFACTS="$(artifact false 1)" superseded "$label" 1 no "$jobs"
  total=$((total + 1))
  if grep -q "^::error::.*'$conclusion'" "$work/stdout" && ! grep -q 'actions/artifacts' "$work/log"; then
    echo "ok   - $label: reported as $conclusion, no tree looked up"
  else
    echo "FAIL - $label: reported as $conclusion, no tree looked up"
    sed 's/^/       /' "$work/stdout"
    failures=$((failures + 1))
  fi
}
job_failed='{"jobs":[{"id":1,"name":"web","status":"completed","conclusion":"failure"}]}'
for conclusion in failure timed_out startup_failure; do
  for mode in fail stop go; do
    S_ON="$mode" S_RUN="\"status\":\"completed\",\"conclusion\":\"$conclusion\"" \
      ended_red "ended $conclusion without ci-ok: $mode is red over a tested tree" "$conclusion" "$never_ran"
  done
  S_WAIT=off S_RUN="\"status\":\"completed\",\"conclusion\":\"$conclusion\"" \
    ended_red "ended $conclusion without ci-ok: WAIT_CI=off is red" "$conclusion" "$never_ran"
done
ended_red 'cancelled after a job failed, without ci-ok: red over a tested tree' cancelled "$job_failed"
S_SHA="$new_tip" ended_red 'cancelled at the branch tip, without ci-ok: red over a tested tree' cancelled "$never_ran"
S_TIP='' ended_red 'cancelled with an unreadable tip, without ci-ok: red over a tested tree' cancelled "$never_ran"
S_ARTIFACTS="$(artifact false 1)" superseded 'replaced while waiting: a tested tree still releases the deploy' 0 no "$never_ran"

# WAIT_CI=on, and an empty WAIT_CI, keep waiting: a pending push run is not released and a later green one is.
wait_on() {
  local label="$1" value="$2"
  export WAIT_CI="$value"
  expect "$label: pending does not release" 1 0 "$pending"
  expect "$label: waits until green" 0 1 "$pending" "$in_progress" "$success"
  unset WAIT_CI
}
wait_on 'WAIT_CI=on' on
wait_on 'empty WAIT_CI' ''

# Any other value fails before the API is queried.
for value in no OFF; do
  total=$((total + 1))
  printf '%s\n' "$success" > "$work/states"
  export WAIT_CI="$value"
  run 0
  unset WAIT_CI
  if [ "$status" = 1 ] && [ ! -s "$work/log" ] && grep -q '::error::WAIT_CI' "$work/stdout"; then
    echo "ok   - invalid WAIT_CI '$value' fails before querying"
  else
    echo "FAIL - invalid WAIT_CI '$value' fails before querying (exit $status)"
    failures=$((failures + 1))
  fi
done

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
