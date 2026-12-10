#!/usr/bin/env bash
# Decide se uma execução do Deploy pode seguir para a publicação.
#
# Entrada (variáveis de ambiente):
#   EVENT_NAME    nome do evento do GitHub (push, workflow_dispatch...)
#   HEAD_MESSAGE  mensagem completa do commit de head do push (só a primeira linha, o assunto, conta)
#   PRODUCTION_QUEUE  `true` ou `false`: se o push entrou no grupo de concorrência da produção (a triagem do
#                     deploy.yml). Obrigatória no push; ignorada nos outros eventos.
#   ALERT_DRILL   `true` no ensaio do alerta: nada é publicado, então a Nightly não é consultada.
#   RELEASE_SHA   o commit que seria publicado (github.sha).
#   RELEASE_FILES os arquivos que `scripts/release-version.mjs --prepare` escreve, um por linha (saída de --files).
#   GITHUB_REPOSITORY, GITHUB_SERVER_URL, GH_TOKEN  o repositório, o endereço do GitHub e o token (actions: read).
#   NIGHTLY_WORKFLOW  arquivo do workflow da Nightly (padrão nightly.yml).
#   NIGHTLY_EVENTS    eventos da Nightly que valem, separados por espaço (padrão: schedule workflow_dispatch).
#   NIGHTLY_RUNS      quantas execuções recentes de cada evento examinar (padrão 50, máximo 100).
#   NIGHTLY_BRANCH    a branch cujas execuções da Nightly valem (padrão develop, a branch padrão e a da produção).
#   RELEASE_VERSION_SCRIPT  o scripts/release-version.mjs que confere o conteúdo (padrão: o do repositório deste script).
#
# Saída: imprime `publish=true` ou `publish=false` e, se GITHUB_OUTPUT existir, grava a mesma linha nele.
#
# Regras:
#   - workflow_dispatch segue sempre: a execução manual e o ensaio do alerta não dependem do commit.
#   - push segue só se o assunto do commit de head é exatamente `chore: release x.y.z` (SemVer sem sufixo).
#   - qualquer outro evento não publica; evento vazio falha.
#   - no push, um release precisa estar na fila da produção para publicar. Os demais pushes encerram com publish=false.
#   - antes de responder publish=true (push ou manual, fora do ensaio), a execução mais recente da Nightly que TESTOU o
#     commit publicado precisa ter terminado com sucesso. Uma execução que testou o pai também vale só se o commit tem
#     um pai só, modifica apenas arquivos de RELEASE_FILES e, no conteúdo (lido pela API nos dois commits), cada um
#     mudou só no que `release-version.mjs --prepare` escreve (`--version-only` confere); a mais recente entre as duas
#     decide. Qualquer outra mudança, até uma dependência num desses arquivos, exige a Nightly no próprio commit.
#     Ausente, com falha, cancelada ou em andamento: o gate falha com ::error::, e o notify avisa.
#   - só valem execuções da NIGHTLY_BRANCH (develop): uma execução manual em outra branch roda o nightly.yml dela.
#   - no horário (schedule), o head_sha da execução é da develop, a branch padrão. Quem diz o que foi testado é o job
#     `tested commit <sha>` do nightly.yml (o sha do checkout fixado pelo job plan),
#     lido pela API de jobs da mesma tentativa (run_attempt) que a lista de execuções informou: uma nova tentativa faz
#     checkout de novo e pode testar outro commit. Execução sem esse job (de antes da mudança, ou cujo plan falhou) não conta:
#     é não verificada e o gate falha fechado. As execuções de pull_request não valem: testam o merge do PR.
#   - o gate olha as NIGHTLY_RUNS (padrão 50) execuções mais recentes de cada evento; um commit testado só além dessa
#     janela conta como ausente.
# A checagem do commit é só pelo assunto; a validação de VERSION, tags e metadados continua no job version do Deploy.
set -euo pipefail

RELEASE_SUBJECT='^chore: release [0-9]+\.[0-9]+\.[0-9]+$'

event="${EVENT_NAME:-}"
message="${HEAD_MESSAGE:-}"
subject="${message%%$'\n'*}"
subject="${subject%$'\r'}"

# Sem evento é erro de ligação no workflow, não "nada a publicar": falhar faz o notify avisar, em vez de um release
# ficar sem publicar em silêncio.
if [ -z "$event" ]; then
  echo "::error::EVENT_NAME vazio: o gate não sabe de que evento veio a execução."
  exit 1
fi

queue="${PRODUCTION_QUEUE:-}"

publish=false
case "$event" in
  workflow_dispatch)
    publish=true
    ;;
  push)
    if printf '%s\n' "$subject" | grep -Eq "$RELEASE_SUBJECT"; then
      publish=true
    fi
    case "$publish:$queue" in
      true:true | false:true | false:false) ;;
      true:false)
        echo "::error::o commit de head é um release, mas o push ficou fora da fila da produção. Confira a triagem do Deploy."
        exit 1
        ;;
      *)
        echo "::error::PRODUCTION_QUEUE deve ser true ou false no push, veio '${queue}'."
        exit 1
        ;;
    esac
    ;;
esac

# version_only <commit> <pai>: lê cada arquivo de $files nos dois commits pela API (repo, server e files vêm de
# require_green_nightly) e confere com `release-version.mjs --version-only` que só mudou o que --prepare escreve.
# Responde com o status; falha da API encerra o gate com erro.
version_only() {
  local sha="$1" parent="$2" file before after out code=0 args=() temps=()
  local script="${RELEASE_VERSION_SCRIPT:-$(dirname "${BASH_SOURCE[0]}")/../../scripts/release-version.mjs}"
  while IFS= read -r file; do
    file="${file%$'\r'}"
    before="$(mktemp)"
    after="$(mktemp)"
    temps+=("$before" "$after")
    if ! gh api "repos/$repo/contents/$file?ref=$parent" -H 'Accept: application/vnd.github.raw+json' > "$before" ||
      ! gh api "repos/$repo/contents/$file?ref=$sha" -H 'Accept: application/vnd.github.raw+json' > "$after"; then
      rm -f "${temps[@]}"
      echo "::error::não consegui ler $file em $parent e $sha na API: sem ele o gate não confere o que o commit mudou. $server/$repo/commit/$sha"
      exit 1
    fi
    args+=("$file" "$before" "$after")
  done <<< "$files"
  out="$(env -u GITHUB_ACTIONS node "$script" --version-only "${args[@]}" 2>&1)" || code=$?
  rm -f "${temps[@]}"
  if [ "$code" -ne 0 ]; then
    echo "::notice::o commit $sha muda mais que a versão: ${out//$'\n'/; }"
    return 1
  fi
}

# Exige a Nightly verde que testou o commit publicado (ou o pai, se o commit só muda a versão). Termina o script com erro se não.
require_green_nightly() {
  local sha="${RELEASE_SHA:-}" repo="${GITHUB_REPOSITORY:-}" server="${GITHUB_SERVER_URL:-https://github.com}"
  local workflow="${NIGHTLY_WORKFLOW:-nightly.yml}" events="${NIGHTLY_EVENTS:-schedule workflow_dispatch}"
  local branch="${NIGHTLY_BRANCH:-develop}"
  local runs_url="$server/$repo/actions/workflows/$workflow"
  local commit parents files candidates status conclusion url run_sha

  if ! grep -Eqx '[0-9a-f]{40}' <<< "$sha" || [ -z "$repo" ] || [ -z "${RELEASE_FILES:-}" ]; then
    echo "::error::RELEASE_SHA, GITHUB_REPOSITORY e RELEASE_FILES são obrigatórios para conferir a Nightly (RELEASE_SHA='${sha}')."
    exit 1
  fi

  if ! commit="$(gh api "repos/$repo/commits/$sha")"; then
    echo "::error::não consegui ler o commit $sha na API: sem ele o gate não confere a Nightly. $server/$repo/commit/$sha"
    exit 1
  fi
  parents="$(jq -r '.parents[].sha' <<< "$commit")"
  files="$(jq -r '.files[] | .filename, (.previous_filename // empty)' <<< "$commit")"

  candidates="$sha"
  if [ "$(grep -c . <<< "$parents")" -eq 1 ] && [ -n "$files" ] &&
    [ "$(jq '[.files[].status] | all(. == "modified")' <<< "$commit")" = true ] &&
    ! grep -qFvx -f <(printf '%s\n' "$RELEASE_FILES") <<< "$files" && version_only "$sha" "$parents"; then
    candidates="$sha $parents"
  else
    echo "::notice::o commit $sha não muda só a versão (ou tem mais de um pai): vale só a Nightly no próprio commit."
  fi

  local window="${NIGHTLY_RUNS:-50}" event_name runs="" run_id attempt created tested jobs matched=""
  for event_name in $events; do
    # A API já filtra evento e branch; o jq confere de novo, para que uma execução de outra branch nunca conte.
    if ! runs+="$(gh api "repos/$repo/actions/workflows/$workflow/runs?event=$event_name&branch=$branch&per_page=$window" |
      jq -r --arg e "$event_name" --arg b "$branch" '.workflow_runs[] | select(.event == $e and .head_branch == $b) |
        [.created_at, .id, .run_attempt, .status, (.conclusion // "none"), .html_url] | @tsv')"$'
'; then
      echo "::error::não consegui listar as execuções da Nightly ($event_name). $runs_url"
      exit 1
    fi
  done

  # Da mais nova para a mais antiga: a primeira que testou um dos candidatos decide.
  # Os jobs lidos são os da tentativa que a lista informou, a mesma do status e da conclusão.
  while IFS=$'	' read -r created run_id attempt status conclusion url; do
    if ! jobs="$(gh api "repos/$repo/actions/runs/$run_id/attempts/$attempt/jobs?per_page=100")"; then
      echo "::error::não consegui ler os jobs da tentativa $attempt da execução $run_id da Nightly, que diriam o commit testado. $url"
      exit 1
    fi
    tested="$(jq -r '[.jobs[].name | select(test("^tested commit [0-9a-f]{40}$")) | split(" ")[2]] | first // empty' <<< "$jobs")"
    # Sem o job do commit testado a execução é não verificada: não vale nem como sucesso nem como bloqueio.
    [ -n "$tested" ] || continue
    case " $candidates " in
      *" $tested "*)
        matched="$tested"
        break
        ;;
    esac
  done < <(grep . <<< "$runs" | sort -r)

  if [ -z "$matched" ]; then
    echo "::error::nenhuma execução da Nightly testou ${candidates// / ou }: a publicação de $sha para aqui. Rode a Nightly (workflow_dispatch na $branch) nesse commit. $runs_url"
    exit 1
  fi
  if [ "$status" != "completed" ] || [ "$conclusion" != "success" ]; then
    echo "::error::a Nightly mais recente que testou $matched está $status/$conclusion: a publicação de $sha para aqui. $url"
    exit 1
  fi
  run_sha="$matched"
  echo "::notice::Nightly verde, testou $run_sha: $url"
}

if [ "$publish" = "true" ]; then
  if [ "${ALERT_DRILL:-}" = "true" ]; then
    echo "::notice::ensaio do alerta: nada é publicado, a Nightly não é consultada."
  else
    require_green_nightly
  fi
  echo "::notice::o commit de head é um release (ou a execução é manual): a publicação segue."
else
  echo "::notice::o commit de head não é um release (chore: release x.y.z): nada é publicado nesta execução."
fi

echo "publish=$publish"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "publish=$publish" >> "$GITHUB_OUTPUT"
fi
