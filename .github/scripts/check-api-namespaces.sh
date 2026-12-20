#!/usr/bin/env bash
# Confere, só lendo os fontes, que todo namespace do projeto de integração da API tem destino declarado em
# api-partitions.json: exatamente uma parte (namespaces menos excludeNamespaces) ou a lista restNamespaces.
# Sem isso um namespace novo cai calado no "rest", que o PR não roda quando só o módulo dele muda.
# Uso: bash .github/scripts/check-api-namespaces.sh [pasta dos testes]
#
# Parte com "classes" (ex.: tv-b) é um recorte de classes do namespace de outra parte e não conta como dona.
#
# Os padrões seguem o --filter-namespace do xUnit usado aqui: "*" no fim casa o prefixo; sem "*", o nome exato.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cfg="${PARTITIONS_FILE:-$here/api-partitions.json}"
tests="${1:-$here/../../apps/api/tests/UniOver.IntegrationTests}"

# read-api-namespaces.awk separa as declarações reais de comentário e texto e recusa as que não consegue ler.
read_out=$(find "$tests" \( -name bin -o -name obj \) -prune -o -type f -name '*.cs' -exec \
  env LC_ALL=C awk -f "$here/read-api-namespaces.awk" {} + | tr -d '\r')
unreadable=$(sed -n 's/^E //p' <<<"$read_out")
if [ -n "$unreadable" ]; then
  printf '%s\n' "$unreadable"
  echo "::error::há fontes de teste em $tests cujo namespace não dá para conferir."
  exit 1
fi
declared=$(sed -n 's/^N //p' <<<"$read_out" | sort -u)
if [ -z "$declared" ]; then
  echo "::error::nenhum namespace encontrado em $tests."
  exit 1
fi

problems=$(jq -rn --slurpfile cfg "$cfg" --arg declared "$declared" '
  def matches($ns; $patterns):
    any($patterns[]?; if endswith("*") then .[:-1] as $prefix | ($ns | startswith($prefix)) else . == $ns end);

  $cfg[0] as $c |
  $declared | split("\n")[] | sub("\r$"; "") | select(length > 0) | . as $ns |
  [ $c.parts[] | select((has("classes") | not) and matches($ns; .namespaces) and (matches($ns; .excludeNamespaces) | not)) | .name ] as $owners |
  if ($owners | length) > 1 then "\($ns): em mais de uma parte (\($owners | join(", ")))"
  elif ($owners | length) == 0 and (matches($ns; $c.restNamespaces) | not) then "\($ns): sem partição"
  else empty end
' | tr -d '\r')

if [ -n "$problems" ]; then
  printf '%s\n' "$problems"
  echo "::error::namespaces de teste sem destino único em $cfg: ajuste parts[].namespaces ou restNamespaces."
  exit 1
fi
echo "Conferido: todo namespace de integração tem partição."
