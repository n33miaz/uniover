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
# Sem arquivo do commit (ou do conteúdo), a API "falha"; sem execuções, a lista vem vazia; uma execução sem arquivo de
# jobs só tem o job plan. A lista de execuções não filtra a branch: quem filtra é o próprio gate.
# Os jobs de uma tentativa vêm de jobs-<id>-<tentativa>.json; o endpoint sem tentativa devolve os da mais recente
# (jobs-<id>.json), como a API. O filtro por head_sha e o endpoint sem tentativa existem só para rodar a versão anterior
# do gate (GATE=...) contra os mesmos casos.
work="$(mktemp -d)"
trap 'rm -f "$work"/bin/gh "$work"/fixtures/*.json "$work"/fixtures/*.tmp "$work"/fixtures/*.content; rmdir "$work"/bin "$work"/fixtures "$work"' EXIT
mkdir -p "$work/bin" "$work/fixtures"
fixtures="$work/fixtures"
cat > "$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
[ "$1" = api ] || exit 2
runs="$FIXTURES/runs.json"
[ -f "$runs" ] || echo '{"workflow_runs":[]}' > "$runs"
case "$2" in
  repos/*/commits/*) cat "$FIXTURES/commit-${2##*/}.json" 2> /dev/null || exit 1 ;;
  repos/*/contents/*)
    rest="${2#repos/*/*/contents/}"
    path="${rest%%\?*}"
    cat "$FIXTURES/content-${rest##*\?ref=}-${path//\//__}.content" 2> /dev/null || exit 1
    ;;
  repos/*/actions/workflows/nightly.yml/runs\?event=*)
    event="${2#*event=}"
    jq --arg e "${event%%&*}" '{workflow_runs: [.workflow_runs[] | select(.event == $e)]}' "$runs"
    ;;
  repos/*/actions/workflows/nightly.yml/runs\?head_sha=*)
    sha="${2#*head_sha=}"
    jq --arg s "${sha%%&*}" '{workflow_runs: [.workflow_runs[] | select(.head_sha == $s)]}' "$runs"
    ;;
  repos/*/actions/runs/*/attempts/*/jobs*)
    id="${2#*/runs/}"
    attempt="${2#*/attempts/}"
    cat "$FIXTURES/jobs-${id%%/*}-${attempt%%/*}.json" 2> /dev/null || echo '{"jobs":[{"name":"plan"}]}'
    ;;
  repos/*/actions/runs/*/jobs*)
    id="${2#*/runs/}"
    cat "$FIXTURES/jobs-${id%%/*}.json" 2> /dev/null || echo '{"jobs":[{"name":"plan"}]}'
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$work/bin/gh"

REL=1111111111111111111111111111111111111111
PARENT=2222222222222222222222222222222222222222
OTHER=4444444444444444444444444444444444444444
SCHEDULE_HEAD=9999999999999999999999999999999999999999
RUN_HEAD="$SCHEDULE_HEAD"
RUN_BRANCH=develop
RUN_ATTEMPT=1
run_seq=0
VERSION_FILES=$'VERSION\nmodules.json\nCHANGELOG.md\napps/web/package.json\napps/web/package-lock.json\napps/agent/pyproject.toml\napps/agent/uv.lock\napps/api/Directory.Build.props'

# commit_fixture <pais separados por espaço> <arquivos...>: o commit $REL como a API o devolve.
commit_fixture() {
  local parents="$1"
  shift
  jq -n --arg parents "$parents" --arg status "${FILE_STATUS:-modified}" \
    '{parents: ($parents | split(" ") | map({sha: .})), files: ($ARGS.positional | map({filename: ., status: $status}))}' \
    --args "$@" > "$fixtures/commit-$REL.json"
}

# content_fixture <sha> <caminho> <conteúdo>: o arquivo como a API de conteúdo o devolve naquele commit.
content_fixture() {
  printf '%s' "$3" > "$fixtures/content-$1-${2//\//__}.content"
}

OLD_ENTRY=$'## [0.79.0](https://github.com/o/r/compare/v0.78.0...v0.79.0) (2026-12-01)\n\n\n### Maintenance\n\n* no user-facing changes\n\n'
NEW_ENTRY=$'## [0.80.0](https://github.com/o/r/compare/v0.79.0...v0.80.0) (2026-12-05)\n\n\n### Bug Fixes\n\n* corrige algo\n\n'

# version_contents <sha> <versão> <entradas do CHANGELOG>: os arquivos de versão em <sha>, como --prepare os escreve.
version_contents() {
  local sha="$1" v="$2" name modules='{'
  content_fixture "$sha" VERSION "$v"$'\n'
  # Montado à mão, e não pelo jq: o texto precisa ser o que --prepare grava (LF e recuo de 2) em qualquer sistema.
  for name in identity devices tv training shopping web agent; do
    modules+=$'\n  "'"$name"'": "'"$v"'",'
  done
  content_fixture "$sha" modules.json "${modules%,}"$'\n}\n'
  content_fixture "$sha" CHANGELOG.md $'# Changelog\n\n'"$3"
  content_fixture "$sha" apps/web/package.json $'{\n  "name": "web",\n  "version": "'"$v"$'",\n  "dependencies": {\n    "a": "1.0.0"\n  }\n}\n'
  content_fixture "$sha" apps/web/package-lock.json $'{\n  "name": "web",\n  "version": "'"$v"$'",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "web",\n      "version": "'"$v"$'"\n    }\n  }\n}\n'
  content_fixture "$sha" apps/agent/pyproject.toml $'[project]\nname = "uniover-agent"\nversion = "'"$v"$'"\n'
  content_fixture "$sha" apps/agent/uv.lock $'version = 1\n\n[[package]]\nname = "outro"\nversion = "9.9.9"\n\n[[package]]\nname = "uniover-agent"\nversion = "'"$v"$'"\n'
  content_fixture "$sha" apps/api/Directory.Build.props $'<Project>\n  <PropertyGroup>\n    <Version>'"$v"$'</Version>\n  </PropertyGroup>\n</Project>\n'
}

# runs_fixture <commit testado ou -> <criação|evento|status|conclusão>...: execuções da Nightly que testaram <commit>.
# O head_sha da execução é $RUN_HEAD, que por padrão representa o head da develop no agendamento; a branch é $RUN_BRANCH
# e a tentativa listada é $RUN_ATTEMPT.
# Com `-` a execução não tem o job do commit testado, como as de antes da mudança no nightly.yml.
runs_fixture() {
  local tested="$1" row created event status conclusion
  shift
  [ -f "$fixtures/runs.json" ] || echo '{"workflow_runs":[]}' > "$fixtures/runs.json"
  # Substitui as execuções que já testaram este commit (o caso comum de reset_fixtures põe uma verde no pai).
  jq --arg t "$tested" '.workflow_runs |= map(select(.tested != $t))' "$fixtures/runs.json" > "$fixtures/runs.tmp" &&
    mv "$fixtures/runs.tmp" "$fixtures/runs.json"
  for row in "$@"; do
    IFS='|' read -r created event status conclusion <<< "$row"
    run_seq=$((run_seq + 1))
    jq --arg c "$created" --arg e "$event" --arg s "$status" --arg k "$conclusion" --arg h "$RUN_HEAD" --arg t "$tested" \
      --arg b "$RUN_BRANCH" --argjson a "$RUN_ATTEMPT" --argjson id "$run_seq" \
      '.workflow_runs += [{created_at: $c, id: $id, run_attempt: $a, event: $e, status: $s,
        conclusion: (if $k == "" then null else $k end), head_sha: $h, head_branch: $b, tested: $t,
        html_url: ("https://github.com/o/r/actions/runs/" + ($id | tostring))}]' \
      "$fixtures/runs.json" > "$fixtures/runs.tmp" && mv "$fixtures/runs.tmp" "$fixtures/runs.json"
    if [ "$tested" = "-" ]; then
      echo '{"jobs":[{"name":"plan"},{"name":"agent-full"}]}' > "$fixtures/jobs-$run_seq.json"
    else
      jq -n --arg t "$tested" '{jobs: [{name: "plan"}, {name: ("tested commit " + $t)}, {name: "agent-full"}]}' \
        > "$fixtures/jobs-$run_seq.json"
    fi
    cp "$fixtures/jobs-$run_seq.json" "$fixtures/jobs-$run_seq-$RUN_ATTEMPT.json"
  done
}

# reset_fixtures: o caso comum, um release que só muda a versão e com a Nightly verde no pai.
reset_fixtures() {
  rm -f "$fixtures"/*.json "$fixtures"/*.tmp "$fixtures"/*.content
  # shellcheck disable=SC2086
  commit_fixture "$PARENT" $VERSION_FILES
  version_contents "$PARENT" 0.79.0 "$OLD_ENTRY"
  version_contents "$REL" 0.80.0 "$NEW_ENTRY$OLD_ENTRY"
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
rm -f "$fixtures/runs.json"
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
rm -f "$fixtures/runs.json"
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
# O head_sha da execução agendada e o commit fixado no checkout da develop podem divergir.
reset_fixtures
rm -f "$fixtures/runs.json"
runs_fixture "$PARENT" '2026-12-04T06:10:00Z|schedule|completed|success'
nightly true 'agendada com head_sha da develop que testou o pai publica'
reset_fixtures
rm -f "$fixtures/runs.json"
RUN_HEAD="$REL" runs_fixture "$OTHER" '2026-12-04T06:10:00Z|schedule|completed|success'
nightly false 'head_sha igual ao release, mas o commit testado é outro, não publica'
reset_fixtures
rm -f "$fixtures/runs.json"
RUN_HEAD="$PARENT" runs_fixture "$OTHER" '2026-12-04T06:10:00Z|workflow_dispatch|completed|success'
nightly false 'head_sha igual ao pai, mas o commit testado é outro, não publica'
reset_fixtures
rm -f "$fixtures/runs.json"
RUN_HEAD="$REL" runs_fixture - '2026-12-04T06:10:00Z|schedule|completed|success'
nightly false 'verde sem a informação do commit testado é não verificada e não publica'
reset_fixtures
runs_fixture "$OTHER" '2026-12-04T07:00:00Z|schedule|completed|failure'
nightly true 'execução mais nova vermelha em outro commit não bloqueia a verde do pai'
reset_fixtures
runs_fixture - '2026-12-04T07:00:00Z|schedule|completed|success'
nightly true 'execução mais nova sem commit testado é ignorada e a verde do pai vale'
reset_fixtures
runs_fixture "$REL" '2026-12-04T07:00:00Z|schedule|completed|failure'
nightly false 'execução mais nova vermelha que testou o release bloqueia a verde do pai'

# O pai só vale se cada arquivo de versão mudou apenas no que --prepare escreve: o conteúdo decide, não só o caminho.
reset_fixtures
content_fixture "$REL" apps/web/package.json $'{\n  "name": "web",\n  "version": "0.80.0",\n  "dependencies": {\n    "a": "1.0.0",\n    "b": "2.0.0"\n  }\n}\n'
nightly false 'release que acrescenta dependência no package.json do web não usa a Nightly do pai'
runs_fixture "$REL" '2026-12-04T05:00:00Z|workflow_dispatch|completed|success'
nightly true 'release que acrescenta dependência, com Nightly verde no próprio SHA, publica'
reset_fixtures
content_fixture "$REL" apps/agent/uv.lock $'version = 1\n\n[[package]]\nname = "outro"\nversion = "9.9.10"\n\n[[package]]\nname = "uniover-agent"\nversion = "0.80.0"\n'
nightly false 'release que troca outro pacote no uv.lock não usa a Nightly do pai'
reset_fixtures
content_fixture "$REL" apps/api/Directory.Build.props $'<Project>\n  <PropertyGroup>\n    <Version>$([System.IO.File]::ReadAllText(x))</Version>\n  </PropertyGroup>\n</Project>\n'
nightly false 'versão que não é SemVer no Directory.Build.props não usa a Nightly do pai'
reset_fixtures
content_fixture "$REL" CHANGELOG.md $'# Changelog\n\n'"$NEW_ENTRY${OLD_ENTRY/no user-facing/sem}"
nightly false 'release que edita uma entrada antiga do CHANGELOG não usa a Nightly do pai'
reset_fixtures
# shellcheck disable=SC2086
FILE_STATUS=added commit_fixture "$PARENT" $VERSION_FILES
nightly false 'arquivo de versão criado no release não usa a Nightly do pai'
reset_fixtures
rm -f "$fixtures/content-$PARENT-apps__web__package.json.content"
nightly false 'falha da API ao ler um arquivo de versão não publica'

# A execução listada e os jobs lidos são da mesma tentativa: uma nova tentativa do horário faz checkout da develop de
# novo e pode testar outro commit.
reset_fixtures
rm -f "$fixtures/runs.json"
runs_fixture "$OTHER" '2026-12-04T06:10:00Z|schedule|completed|success'
jq -n --arg t "$PARENT" '{jobs: [{name: "plan"}, {name: ("tested commit " + $t)}]}' > "$fixtures/jobs-$run_seq.json"
nightly false 'jobs da tentativa mais nova não valem para o status da tentativa listada'
reset_fixtures
rm -f "$fixtures/runs.json"
RUN_ATTEMPT=2 runs_fixture "$PARENT" '2026-12-04T06:10:00Z|schedule|completed|success'
nightly true 'tentativa 2 verde que testou o pai publica'

# Só vale a Nightly da develop: uma execução manual em outra branch roda o nightly.yml dessa branch.
reset_fixtures
rm -f "$fixtures/runs.json"
RUN_BRANCH=feature/x runs_fixture "$PARENT" '2026-12-04T06:10:00Z|workflow_dispatch|completed|success'
nightly false 'Nightly verde em outra branch não publica'
reset_fixtures
RUN_BRANCH=feature/x runs_fixture "$REL" '2026-12-04T07:00:00Z|workflow_dispatch|completed|success'
nightly true 'Nightly mais nova em outra branch é ignorada e a verde do pai na develop vale'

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
