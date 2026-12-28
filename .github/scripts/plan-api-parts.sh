#!/usr/bin/env bash
# Seleciona quais partes de integração da API (api-partitions.json + "rest") precisam rodar para os caminhos
# alterados. Uso:
#   printf '%s\n' "${files[@]}" | bash .github/scripts/plan-api-parts.sh
#   bash .github/scripts/plan-api-parts.sh <caminho...>
#
# Regras (com padrões quando campos opcionais não aparecem no JSON):
#   1. Caminho fora de `scope` (padrão: ["apps/api/**"]) é ignorado.
#   2. Caminho em `sharedPaths` (ex.: migrations e *.Contracts dentro de um módulo) seleciona todas as partes.
#   3. Caminho que casa com `paths` (e não com `exclude`) de uma ou mais partes, ou com `restPaths`, seleciona essas partes.
#   4. Qualquer outro caminho dentro de `scope` (infra compartilhada, SharedKernel, BuildingBlocks, Host,
#      Directory.Packages.props, scripts de teste ou módulo novo ainda sem mapeamento) seleciona todas as partes.
#   5. Caminho que casa com `alsoPaths` de uma parte soma essa parte ao que as regras 3 e 4 escolheram. Não conta
#      como mapeamento: o caminho sem outra parte continua selecionando todas (regra 4). Serve à parte que confere a
#      superfície HTTP inteira (o contrato OpenAPI), que qualquer código de produção da API pode mudar.
#
# Saída (também gravada em GITHUB_OUTPUT quando definido):
#   parts=<nomes separados por vírgula>
#   api_parts=<the chosen ones the `api` job runs after its own tests, separated by commas>
#   has_parts=true|false (whether the matrix has any part)
#   api_matrix={"include":[{"name":"..."}]} (the other chosen parts, one `api-integration` job each)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cfg="${PARTITIONS_FILE:-$here/api-partitions.json}"
# Short parts (about 30 s of tests): the `api` job has already compiled the solution, a job of their own would do it again.
# A name that is no longer in the configuration only leaves its part in the matrix.
in_api_job='["agent-protocol","guards"]'

if [ ! -f "$cfg" ]; then
  echo "::error::arquivo de partições não encontrado: $cfg"
  exit 1
fi

if ! jq -e '
  (.parts | type == "array" and length > 0) and
  ([.parts[].name] | all(type == "string" and length > 0) and (index("rest") | not) and (length == (unique | length)))
' "$cfg" >/dev/null; then
  echo "::error::$cfg: nomes de parte inválidos, repetidos ou usando o nome reservado \"rest\"."
  exit 1
fi

if [ "$#" -gt 0 ]; then
  raw_files="$(printf '%s\n' "$@")"
else
  raw_files="$(cat)"
fi

out=$(jq -rn --slurpfile cfg "$cfg" --argjson in_api_job "$in_api_job" --arg files "$raw_files" '
  def escape_re: gsub("(?<c>[.+^$()|\\[\\]{}\\\\])"; "\\\(.c)");
  def glob_to_re:
    "^" + (
      [scan("^\\*\\*/|/\\*\\*/|/\\*\\*$|\\*\\*|\\*|\\?|/|[^*?/]+") |
        if . == "/**/" then "(?:/.+)?/"
        elif . == "**/" then "(?:.+/)?"
        elif . == "/**" then "/.+"
        elif . == "**" then ".*"
        elif . == "*" then "[^/]*"
        elif . == "?" then "[^/]"
        else escape_re
        end
      ] | join("")
    ) + "$";
  def matches_any($path; $globs):
    any($globs[]?; . as $g | ($path | test($g | glob_to_re)));

  ($cfg[0]) as $c |
  ($c.scope // ["apps/api/**"]) as $scope |
  ($c.sharedPaths // []) as $shared |
  ($c.restPaths // []) as $rest_paths |
  ($c.parts) as $parts |
  ([ $parts[].name ] + ["rest"]) as $all_names |
  [
    $files
    | split("\n")[]
    | gsub("\\\\"; "/")
    | sub("\r$"; "")
    | sub("^\\./+"; "")
    | select(length > 0)
  ] as $changed |
  (
    reduce $changed[] as $f (
      [];
      if (matches_any($f; $scope) | not) then
        .
      elif matches_any($f; $shared) then
        . + $all_names
      else
        (
          [
            $parts[]
            | select(matches_any($f; .paths // []) and (matches_any($f; .exclude // []) | not))
            | .name
          ] + (if matches_any($f; $rest_paths) then ["rest"] else [] end)
        ) as $hit |
        [ $parts[] | select(matches_any($f; .alsoPaths // [])) | .name ] as $also |
        if ($hit | length) > 0 then . + $hit + $also else . + $all_names end
      end
    )
  ) as $picked |
  [ $all_names[] | . as $n | select(($picked | index($n)) != null) ] as $ordered |
  ($ordered - $in_api_job) as $matrix |
  "has_parts=\(($matrix | length) > 0)",
  "parts=\($ordered | join(","))",
  "api_parts=\($ordered - $matrix | join(","))",
  "api_matrix=\({include: [$matrix[] | {name: .}]} | tojson)"
' | tr -d '\r')

printf '%s\n' "$out"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf '%s\n' "$out" >> "$GITHUB_OUTPUT"
fi
