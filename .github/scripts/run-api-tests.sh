#!/usr/bin/env bash
# Roda uma parte do teste da API, com cobertura. Uso: run-api-tests.sh <parte> [--no-build]
#
# <parte> é um nome de api-partitions.json (recorte do projeto de integração por namespace) ou "rest", o
# complemento: a solução inteira menos os namespaces das outras partes. O projeto de integração (um container de
# Postgres, todas as classes na mesma coleção do xUnit, portanto em fila) é quem pesa; repartir os namespaces entre
# jobs é o que o encurta. Os demais projetos de teste (segundos) e os namespaces não reivindicados ficam no "rest".
#
# O "rest" supõe a solução já compilada pelo passo anterior do job (dotnet build -warnaserror); as outras partes
# compilam só o que o projeto de integração puxa, ou nada com --no-build (job `api`, que já compilou a solução).
# Um tipo de filtro por comando: misturar --filter-namespace com
# --filter-class combina por E e roda zero testes (código de saída 8). As exceções são excludeNamespaces e excludeClasses,
# que usam o E (namespace E NÃO classe). Uma parte com "classes" (ex.: tv-b, que divide o namespace Tv com a parte tv)
# roda só com --filter-class, sem filtro de namespace; os "namespaces" dela servem ao rest e às conferências.
set -euo pipefail

part="${1:?informe a parte: um nome de api-partitions.json ou \"rest\"}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cfg="$here/api-partitions.json"

# Roda de dentro de apps/api: o global.json de lá liga o Microsoft.Testing.Platform no dotnet test.
cd "$here/../../apps/api"

# jq no Windows (para quem rodar este script no Git Bash) termina as linhas com CRLF; o tr o tira em qualquer sistema.
jqr() { jq -r "$@" | tr -d '\r'; }

# Before any dotnet test, so a failing registry is retried here and not seen as failed tests.
bash "$here/pull-test-images.sh" "$(jqr .project "$cfg")" "${@:2}"

# Pasta fixa: o upload da cobertura procura apps/api/TestResults/*.cobertura.xml, rode a parte em solução ou em projeto.
# --output Detailed lista cada teste com a duração: o log do job dá o tempo por classe para equilibrar as partes.
common=("${@:2}" --coverage --coverage-output-format cobertura --results-directory "$PWD/TestResults" --output Detailed)

if [ "$part" = "rest" ]; then
  mapfile -t claimed < <(jqr '.parts[].namespaces[]' "$cfg")
  exec dotnet test --solution UniOver.slnx --no-build "${common[@]}" --filter-not-namespace "${claimed[@]}"
fi

mapfile -t patterns < <(jqr --arg n "$part" '.parts[] | select(.name == $n) | .namespaces[]' "$cfg")
if [ "${#patterns[@]}" -eq 0 ]; then
  echo "::error::a parte \"$part\" não existe em api-partitions.json."
  exit 1
fi
# O projeto de integração traz a extensão de hangdump: se um teste travar, em 15 min a execução termina listando os testes que
# ainda estavam em curso (em vez de ficar calada até o teto de 20 min do job). HANGDUMP_TIMEOUT vazio desliga; o prazo é do tempo total da parte (a mais lenta das nomeadas leva ~14 min no GitHub, com a compilação).
hang=()
if [ -n "${HANGDUMP_TIMEOUT-15m}" ]; then hang=(--hangdump --hangdump-timeout "${HANGDUMP_TIMEOUT-15m}" --hangdump-type Mini); fi
# excludeNamespaces e excludeClasses tiram da parte o que outra parte pega; namespace e not-* combinam por E.
mapfile -t excluded < <(jqr --arg n "$part" '.parts[] | select(.name == $n) | .excludeNamespaces[]?' "$cfg")
mapfile -t excluded_classes < <(jqr --arg n "$part" '.parts[] | select(.name == $n) | .excludeClasses[]?' "$cfg")
mapfile -t classes < <(jqr --arg n "$part" '.parts[] | select(.name == $n) | .classes[]?' "$cfg")
if [ "${#classes[@]}" -gt 0 ]; then
  exec dotnet test --project "$(jqr .project "$cfg")" "${common[@]}" "${hang[@]}" --filter-class "${classes[@]}"
fi
skip=()
if [ "${#excluded[@]}" -gt 0 ]; then skip+=(--filter-not-namespace "${excluded[@]}"); fi
if [ "${#excluded_classes[@]}" -gt 0 ]; then skip+=(--filter-not-class "${excluded_classes[@]}"); fi
exec dotnet test --project "$(jqr .project "$cfg")" "${common[@]}" "${hang[@]}" --filter-namespace "${patterns[@]}" "${skip[@]}"
