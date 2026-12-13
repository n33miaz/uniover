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

continuous=(version:success migrate:success deploy:success dast:success release:skipped sign-agent-manifest:skipped publish:skipped launcher:skipped web-assets:skipped)
full=(version:success migrate:success deploy:success dast:success release:success sign-agent-manifest:success publish:success launcher:success web-assets:success)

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

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
