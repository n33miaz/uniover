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
#
# Saída: imprime `publish=true` ou `publish=false` e, se GITHUB_OUTPUT existir, grava a mesma linha nele.
#
# Regras:
#   - workflow_dispatch segue sempre: a execução manual e o ensaio do alerta não dependem do commit.
#   - push segue só se o assunto do commit de head é exatamente `chore: release x.y.z` (SemVer sem sufixo).
#   - qualquer outro evento não publica; evento vazio falha.
#   - no push, um release precisa estar na fila da produção para publicar. Os demais pushes encerram com publish=false.
#   - antes de responder publish=true (push ou manual, fora do ensaio), a execução mais recente da Nightly que TESTOU o
#     commit publicado precisa ter terminado com sucesso. Se o commit tem um pai só e mexe apenas em RELEASE_FILES, uma
#     execução que testou o pai também vale (o commit de release só muda a versão); a mais recente entre as duas decide.
#     Ausente, com falha, cancelada ou em andamento: o gate falha com ::error::, e o notify avisa.
#   - o commit testado NÃO é o head_sha da execução: no horário (schedule) o head_sha é o da main, mas o checkout é o da
#     develop. Quem diz o que foi testado é o job `tested commit <sha>` do nightly.yml (o sha fixado pelo job plan),
#     lido pela API de jobs da execução. Execução sem esse job (de antes da mudança, ou cujo plan falhou) não conta:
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

# Exige a Nightly verde que testou o commit publicado (ou o pai, se o commit só muda a versão). Termina o script com erro se não.
require_green_nightly() {
  local sha="${RELEASE_SHA:-}" repo="${GITHUB_REPOSITORY:-}" server="${GITHUB_SERVER_URL:-https://github.com}"
  local workflow="${NIGHTLY_WORKFLOW:-nightly.yml}" events="${NIGHTLY_EVENTS:-schedule workflow_dispatch}"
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
    ! grep -qFvx -f <(printf '%s\n' "$RELEASE_FILES") <<< "$files"; then
    candidates="$sha $parents"
  else
    echo "::notice::o commit $sha não mexe só nos arquivos de versão (ou tem mais de um pai): vale só a Nightly no próprio commit."
  fi

  local window="${NIGHTLY_RUNS:-50}" event_name runs="" run_id created tested jobs matched=""
  for event_name in $events; do
    if ! runs+="$(gh api "repos/$repo/actions/workflows/$workflow/runs?event=$event_name&per_page=$window" |
      jq -r '.workflow_runs[] | [.created_at, .id, .status, (.conclusion // "none"), .html_url] | @tsv')"$'
'; then
      echo "::error::não consegui listar as execuções da Nightly ($event_name). $runs_url"
      exit 1
    fi
  done

  # Da mais nova para a mais antiga: a primeira que testou um dos candidatos decide.
  while IFS=$'	' read -r created run_id status conclusion url; do
    if ! jobs="$(gh api "repos/$repo/actions/runs/$run_id/jobs?per_page=100")"; then
      echo "::error::não consegui ler os jobs da execução $run_id da Nightly, que diriam o commit testado. $url"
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
    echo "::error::nenhuma execução da Nightly testou ${candidates// / ou }: a publicação de $sha para aqui. Rode a Nightly (workflow_dispatch na develop) nesse commit. $runs_url"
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
