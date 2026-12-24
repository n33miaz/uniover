#!/usr/bin/env bash
# Casos da função alert_clearable do job notify (.github/workflows/deploy.yml, entre os marcadores alert-clearable):
# quando uma execução pode fechar a issue "Deploy failed". A função fica no próprio workflow porque o notify não
# faz checkout; o teste a extrai de lá e a carrega.
# Uso: bash .github/scripts/alert-clearable.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workflow="$here/../workflows/deploy.yml"
block="$(sed -n '/# alert-clearable:begin/,/# alert-clearable:end/p' "$workflow" | sed 's/^          //')"
if [ -z "$block" ]; then
  echo "FAIL - o notify não tem a função alert_clearable entre os marcadores"
  exit 1
fi
eval "$block"
failures=0
total=0

continuous=(version:success migrate:success deploy:success dast:success release:skipped sign-agent-manifest:skipped publish:skipped launcher-build:skipped launcher:skipped web-assets:skipped)
full=(version:success migrate:success deploy:success dast:success release:success sign-agent-manifest:success publish:success launcher-build:success launcher:success web-assets:success)

# expect <descrição> <esperado 0|1> <texto da issue> <pares...>
expect() {
  local label="$1" expected="$2" text="$3" status=0
  shift 3
  alert_clearable "$text" "$@" > /dev/null 2>&1 || status=$?
  total=$((total + 1))
  if [ "$status" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado saída $expected, veio $status"
    failures=$((failures + 1))
  fi
}

signing='@owner the deploy of commit abc123 (version 1.2.3) on branch develop failed in job(s): sign-agent-manifest. Run: https://x/runs/1'
migrate='@owner the deploy of commit abc123 on branch develop failed in job(s): migrate. Run: https://x/runs/2'

expect 'deploy contínuo não fecha o alerta aberto pela assinatura do manifesto' 1 "$signing" "${continuous[@]}"
expect 'release completa fecha o alerta da assinatura' 0 "$signing" "${full[@]}"
expect 'deploy contínuo fecha o alerta aberto pela migração' 0 "$migrate" "${continuous[@]}"
expect 'comentário posterior com outro job mantém o alerta aberto' 1 "$migrate"$'\n'"$signing" "${continuous[@]}"
expect 'issue sem lista de jobs (título antigo) fecha como antes' 0 'Publicação falhou, sem lista' "${continuous[@]}"
expect 'job da issue que falhou de novo não fecha' 1 "$migrate" version:success migrate:failure deploy:success dast:success

# alert_can_close reads the issue with gh (stubbed here) and keeps only the records the workflow wrote.
gh_status=0
gh_output=''
gh() {
  printf '%s' "$gh_output"
  return "$gh_status"
}

# expect_read <description> <expected 0|1> <gh exit status> <gh output> <pairs...>
expect_read() {
  local label="$1" expected="$2" status=0
  gh_status="$3"
  gh_output="$4"
  shift 4
  alert_can_close 7 "$@" > /dev/null 2>&1 || status=$?
  total=$((total + 1))
  if [ "$status" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado saída $expected, veio $status"
    failures=$((failures + 1))
  fi
}

issue_json() {
  jq -cn --arg body "$1" --arg body_author "$2" --arg comment "$3" --arg comment_author "$4" \
    '{author: {login: $body_author}, body: $body, comments: ([{author: {login: $comment_author}, body: $comment}] | map(select(.body != "")))}'
}

human_quote='Looked into it; it looks like the old "failed in job(s): old-build. Run: archived" note again.'

expect_read 'failed issue read keeps the alert open' 1 1 '' "${continuous[@]}"
expect_read 'unreadable issue answer keeps the alert open' 1 0 'not json' "${continuous[@]}"
expect_read 'workflow record of a job that recovered closes' 0 0 "$(issue_json "$migrate" app/github-actions '' '')" "${continuous[@]}"
expect_read 'human comment quoting an old record does not block closing' 0 0 "$(issue_json "$migrate" app/github-actions "$human_quote" someone)" "${continuous[@]}"
expect_read 'workflow comment with another job keeps the alert open' 1 0 "$(issue_json "$migrate" app/github-actions "$signing" github-actions)" "${continuous[@]}"
expect_read 'issue body written by a person is not a record' 0 0 "$(issue_json "$signing" someone '' '')" "${continuous[@]}"

# How many jobs must succeed before the alert closes: the block between the required-successes markers of notify.
required_block="$(sed -n '/# required-successes:begin/,/# required-successes:end/p' "$workflow" | sed 's/^          //')"
# expect_required <description> <expected count> <KIND> <DAST_RESULT>
expect_required() {
  local label="$1" expected="$2" required='' KIND="$3" DAST_RESULT="$4"
  eval "$required_block"
  total=$((total + 1))
  if [ "$required" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: expected $expected, got '$required'"
    failures=$((failures + 1))
  fi
}

expect_required 'a release counts the eleven jobs' 11 release success
expect_required 'a release never closes the alert without the scan' 11 release skipped
expect_required 'a continuous deploy with the scan counts four jobs' 4 continuous success
expect_required 'a continuous deploy that skipped the scan (DEPLOY_DAST=release) counts three' 3 continuous skipped
expect_required 'a failed scan still counts in a continuous deploy' 4 continuous failure

no_scan=(version:success migrate:success deploy:success dast:skipped release:skipped sign-agent-manifest:skipped publish:skipped launcher-build:skipped launcher:skipped web-assets:skipped)
scan='@owner the deploy of commit abc123 on branch develop failed in job(s): dast. Run: https://x/runs/3'
expect 'a continuous deploy without the scan closes an alert opened by migrate' 0 "$migrate" "${no_scan[@]}"
expect 'a continuous deploy without the scan keeps an alert opened by the scan' 1 "$scan" "${no_scan[@]}"

# The step of the deploy job that looks for an open alert (between the alert-open markers). Only a list that was read and
# has no alert says open=false, which is what lets a good deploy skip notify.
export -f gh
export gh_status gh_output
open_block="$(sed -n '/# alert-open:begin/,/# alert-open:end/p' "$workflow" | sed 's/^          //')"
# expect_open <description> <expected output line, empty when the step fails> <gh exit status> <gh output>
expect_open() {
  local label="$1" expected="$2" got
  gh_status="$3"
  gh_output="$4"
  total=$((total + 1))
  # A shell of its own: `set -e` inside the step would not stop an eval that is part of an || list.
  got="$(GITHUB_OUTPUT=/dev/stdout bash -c "$open_block" 2> /dev/null)" || true
  if [ -n "$open_block" ] && [ "$got" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: expected '$expected', got '$got'"
    failures=$((failures + 1))
  fi
}
expect_open 'no open issue: no alert' open=false 0 '[]'
expect_open 'other open issues: no alert' open=false 0 '[{"title":"Nightly run failed"},{"title":"Deploy failed again?"}]'
expect_open 'an open alert is found' open=true 0 '[{"title":"x"},{"title":"Deploy failed"}]'
expect_open 'an open alert with the previous title is found' open=true 0 '[{"title":"Publicação falhou"}]'
expect_open 'a failed read says nothing' '' 1 ''
expect_open 'a failed read that printed an empty list says nothing' '' 1 '[]'
expect_open 'an unexpected answer says nothing' '' 0 '{"message":"nope"}'
expect_open 'an empty answer is not "no alert"' open=true 0 ''

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
