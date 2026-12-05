#!/usr/bin/env bash
# Casos do gate do Deploy (release-gate.sh): o que publica e o que não publica.
# Uso: bash .github/scripts/release-gate.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# GATE troca o script testado (por exemplo, a versão anterior, para ver um caso de regressão falhar).
gate="${GATE:-$here/release-gate.sh}"
failures=0
total=0

# A Nightly e o commit vêm da API do GitHub: um `gh` falso no PATH responde com os arquivos de $fixtures.
# Sem arquivo do commit, a API "falha"; sem arquivo de execuções, a lista vem vazia.
work="$(mktemp -d)"
trap 'rm -f "$work"/bin/gh "$work"/fixtures/*.json; rmdir "$work"/bin "$work"/fixtures "$work"' EXIT
mkdir -p "$work/bin" "$work/fixtures"
fixtures="$work/fixtures"
cat > "$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
[ "$1" = api ] || exit 2
case "$2" in
  repos/*/commits/*) cat "$FIXTURES/commit-${2##*/}.json" 2> /dev/null || exit 1 ;;
  repos/*/actions/workflows/nightly.yml/runs\?head_sha=*)
    sha="${2#*head_sha=}"
    cat "$FIXTURES/runs-${sha%%&*}.json" 2> /dev/null || echo '{"total_count":0,"workflow_runs":[]}'
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$work/bin/gh"

REL=1111111111111111111111111111111111111111
PARENT=2222222222222222222222222222222222222222
VERSION_FILES=$'VERSION\nmodules.json\nCHANGELOG.md\napps/web/package.json\napps/web/package-lock.json\napps/agent/pyproject.toml\napps/agent/uv.lock\napps/api/Directory.Build.props'

# commit_fixture <pais separados por espaço> <arquivos...>: o commit $REL como a API o devolve.
commit_fixture() {
  local parents="$1"
  shift
  jq -n --arg parents "$parents" '{parents: ($parents | split(" ") | map({sha: .})), files: ($ARGS.positional | map({filename: .}))}' \
    --args "$@" > "$fixtures/commit-$REL.json"
}

# runs_fixture <sha> <criação|evento|status|conclusão>...: as execuções da Nightly com head_sha <sha>.
runs_fixture() {
  local sha="$1"
  shift
  printf '%s\n' "$@" | jq -R -s --arg sha "$sha" '{workflow_runs: (split("\n") | map(select(. != "") | split("|")
    | {created_at: .[0], event: .[1], status: .[2], conclusion: (if .[3] == "" then null else .[3] end), head_sha: $sha,
       html_url: ("https://github.com/o/r/actions/runs/" + .[0])}))}' > "$fixtures/runs-$sha.json"
}

# reset_fixtures: o caso comum, um release que só muda a versão e com a Nightly verde no pai.
reset_fixtures() {
  rm -f "$fixtures"/*.json
  # shellcheck disable=SC2086
  commit_fixture "$PARENT" $VERSION_FILES
  runs_fixture "$PARENT" '2026-12-04T03:07:35Z|workflow_dispatch|completed|success'
}

# run_gate <evento> <mensagem> [VAR=valor...]: roda o gate com o gh falso e o ambiente do Deploy.
run_gate() {
  local event="$1" message="$2"
  shift 2
  env -u GITHUB_OUTPUT PATH="$work/bin:$PATH" FIXTURES="$fixtures" EVENT_NAME="$event" HEAD_MESSAGE="$message" \
    PRODUCTION_QUEUE="$(queue_of "$message")" RELEASE_SHA="$REL" RELEASE_FILES="$VERSION_FILES" \
    GITHUB_REPOSITORY=o/r GITHUB_SERVER_URL=https://github.com "$@" bash "$gate"
}

# Espelho do startsWith do deploy.yml: confere o prefixo `chore: release ` sem distinguir maiúsculas de minúsculas.
queue_of() {
  local message="${1,,}"
  case "$message" in
    'chore: release '*) echo true ;;
    *) echo false ;;
  esac
}

# check <esperado true|false> <evento> <mensagem> <descrição>
check() {
  local expected="$1" event="$2" message="$3" label="$4" output actual
  total=$((total + 1))
  reset_fixtures
  output="$(run_gate "$event" "$message" 2>&1 || true)"
  actual="$(printf '%s\n' "$output" | sed -n 's/^publish=//p' | tail -n1)"
  if [ "$actual" = "$expected" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado publish=$expected, veio publish=${actual:-<vazio>}"
    failures=$((failures + 1))
  fi
}

# Publicam
check true push 'chore: release 0.78.4' 'release patch'
check true push 'chore: release 1.0.0' 'release major'
check true push 'chore: release 10.20.300' 'release com vários dígitos'
check true push $'chore: release 0.79.0\n\nCorpo qualquer.' 'release com corpo'
check true push $'chore: release 0.79.0\n\nreviewed-by: someone' 'release com hífen no corpo'
check true push $'chore: release 0.79.0\r\n\r\nCorpo com CRLF e versão 0.79.0+build.7.' 'release com CRLF e sinal de mais no corpo'
check true workflow_dispatch '' 'execução manual sem mensagem'
check true workflow_dispatch 'fix(web): qualquer coisa' 'execução manual com commit comum'

# Não publicam
check false push 'fix(web): stabilize browser scenarios' 'commit comum'
check false push 'chore: release 0.78.4-rc.1' 'versão com sufixo de pré-release'
check false push 'chore: release 0.78.4+build.7' 'versão com metadados de build'
check false push 'Chore: Release 0.78.4' 'assunto com maiúsculas'
check false push 'chore: release 0.78' 'versão incompleta'
check false push 'chore: release v0.78.4' 'versão com prefixo v'
check false push 'chore: release 0.78.4 ' 'espaço no fim do assunto'
check false push 'chore: release 0.78.4 extra' 'texto depois da versão'
check false push ' chore: release 0.78.4' 'espaço no começo do assunto'
check false push 'chore(web): release 0.78.4' 'tipo com escopo'
check false push 'chore: releases 0.78.4' 'palavra diferente'
check false push 'chore:  release 0.78.4' 'dois espaços'
check false push 'Merge pull request #1 from n33miaz/develop' 'merge commit padrão'
check false push $'fix(api): something\n\nchore: release 0.78.4' 'release só no corpo'
check false push '' 'push sem mensagem'
check false pull_request 'chore: release 0.78.4' 'outro evento'

# fails <mensagem> <fila> <descrição>: no push, o gate termina com erro (o notify avisa) em vez de responder publish
fails() {
  local message="$1" queue="$2" label="$3"
  total=$((total + 1))
  if env -u GITHUB_OUTPUT EVENT_NAME=push HEAD_MESSAGE="$message" PRODUCTION_QUEUE="$queue" bash "$gate" > /dev/null 2>&1; then
    echo "FAIL - $label: o gate terminou com sucesso"
    failures=$((failures + 1))
  else
    echo "ok   - $label"
  fi
}

fails 'chore: release 0.78.4' false 'release fora da fila da produção'
fails 'chore: release 0.78.4' '' 'push sem PRODUCTION_QUEUE'
fails 'chore: release 0.78.4' 'sim' 'PRODUCTION_QUEUE inválida'

# Evento vazio é erro de ligação no workflow: o gate falha em vez de responder publish=false
total=$((total + 1))
if env -u GITHUB_OUTPUT EVENT_NAME='' HEAD_MESSAGE='chore: release 0.78.4' bash "$gate" > /dev/null 2>&1; then
  echo "FAIL - evento vazio falha: o gate terminou com sucesso"
  failures=$((failures + 1))
else
  echo "ok   - evento vazio falha"
fi

# nightly <esperado true|false> <descrição> [evento] [VAR=valor...]: um release depois de ajustar as fixtures.
# Publicar exige saída 0 e publish=true no GITHUB_OUTPUT. Não publicar exige saída com erro, um ::error:: com o SHA e um
# link, e nenhum publish=true no GITHUB_OUTPUT.
nightly() {
  local expected="$1" label="$2" event="${3:-push}" out_file output code=0 ok=false
  shift $(($# < 3 ? $# : 3))
  total=$((total + 1))
  out_file="$(mktemp)"
  output="$(run_gate "$event" 'chore: release 0.80.0' GITHUB_OUTPUT="$out_file" "$@" 2>&1)" || code=$?
  if [ "$expected" = true ]; then
    [ "$code" -eq 0 ] && grep -qx 'publish=true' "$out_file" && ok=true
  elif [ "$code" -ne 0 ] && ! grep -q 'publish=true' "$out_file" &&
    grep -q 'https://' <<< "$(grep '^::error::' <<< "$output" | grep '[0-9a-f]\{40\}')"; then
    ok=true
  fi
  rm -f "$out_file"
  if [ "$ok" = true ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label: esperado publish=$expected, saída $code: $output"
    failures=$((failures + 1))
  fi
}

reset_fixtures
nightly true 'Nightly verde no pai publica'
reset_fixtures
runs_fixture "$PARENT" '2026-12-04T03:07:35Z|workflow_dispatch|completed|failure'
nightly false 'Nightly vermelha no pai não publica'
reset_fixtures
runs_fixture "$PARENT" '2026-12-04T03:07:35Z|schedule|completed|cancelled'
nightly false 'Nightly cancelada no pai não publica'
reset_fixtures
rm -f "$fixtures/runs-$PARENT.json"
nightly false 'sem execução da Nightly não publica'
reset_fixtures
runs_fixture "$PARENT" '2026-12-04T03:07:35Z|workflow_dispatch|in_progress|'
nightly false 'Nightly em andamento não publica'
reset_fixtures
runs_fixture "$PARENT" '2026-12-04T00:59:20Z|workflow_dispatch|completed|cancelled' \
  '2026-12-04T03:07:35Z|workflow_dispatch|completed|success' '2026-12-04T01:52:46Z|workflow_dispatch|completed|cancelled'
nightly true 'a mais recente verde decide, mesmo com canceladas antes'
reset_fixtures
runs_fixture "$REL" '2026-12-04T05:00:00Z|workflow_dispatch|completed|failure'
nightly false 'Nightly vermelha no release, mais nova que a verde no pai, não publica'
reset_fixtures
rm -f "$fixtures/runs-$PARENT.json"
runs_fixture "$REL" '2026-12-04T05:00:00Z|schedule|completed|success'
nightly true 'Nightly verde no próprio release publica'
reset_fixtures
runs_fixture "$PARENT" '2026-12-04T03:07:35Z|pull_request|completed|success'
nightly false 'execução de pull_request não vale'
reset_fixtures
# shellcheck disable=SC2086
commit_fixture "$PARENT" $VERSION_FILES apps/api/src/Program.cs
nightly false 'release que mexe fora da versão, sem Nightly no próprio SHA, não publica'
runs_fixture "$REL" '2026-12-04T05:00:00Z|workflow_dispatch|completed|success'
nightly true 'release que mexe fora da versão, com Nightly verde no próprio SHA, publica'
reset_fixtures
# shellcheck disable=SC2086
commit_fixture "$PARENT 3333333333333333333333333333333333333333" $VERSION_FILES
nightly false 'commit com dois pais não usa a Nightly do pai'
reset_fixtures
rm -f "$fixtures/commit-$REL.json"
nightly false 'falha da API ao ler o commit não publica'
reset_fixtures
runs_fixture "$PARENT" '2026-12-04T03:07:35Z|workflow_dispatch|completed|failure'
nightly false 'execução manual também exige a Nightly verde' workflow_dispatch
rm -f "$fixtures"/*.json
nightly true 'ensaio do alerta não consulta a Nightly' workflow_dispatch ALERT_DRILL=true

# Grava em GITHUB_OUTPUT quando existe
total=$((total + 1))
out_file="$(mktemp)"
reset_fixtures
run_gate push 'chore: release 1.2.3' GITHUB_OUTPUT="$out_file" > /dev/null
if [ "$(cat "$out_file")" = "publish=true" ]; then
  echo "ok   - grava publish no GITHUB_OUTPUT"
else
  echo "FAIL - grava publish no GITHUB_OUTPUT: veio '$(cat "$out_file")'"
  failures=$((failures + 1))
fi
rm -f "$out_file"

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
