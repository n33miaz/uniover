#!/usr/bin/env bash
# Decide se uma execução do Deploy pode seguir para a publicação.
#
# Entrada (variáveis de ambiente):
#   EVENT_NAME    nome do evento do GitHub (push, workflow_dispatch...)
#   HEAD_MESSAGE  mensagem completa do commit de head do push (só a primeira linha, o assunto, conta)
#   PRODUCTION_QUEUE  `true` ou `false`: se o push entrou no grupo de concorrência da produção (a triagem do
#                     deploy.yml). Obrigatória no push; ignorada nos outros eventos.
#   DEPLOY_MODE   `release` (padrão) ou `continuous` (a variável de repositório, mesma triagem do deploy.yml):
#                 no modo contínuo todo push publica; no release só o commit de release. Outro valor falha.
#
#   SKIP_SUPERSEDED  on (default) or off: whether a continuous push that is no longer the tip of the branch stops here.
#   GH_TOKEN, GH_REPO, HEAD_SHA, GH_BRANCH, CURRENT_RUN_ID, DEPLOY_WORKFLOW  used only by that check (defaults: the
#                 GITHUB_* variables of the run and deploy.yml; the token needs contents: read and actions: read).
#
# Saída: imprime `publish=true|false` e `release_commit=true|false` e, se GITHUB_OUTPUT existir, grava as
# mesmas linhas nele. `release_commit` diz se a execução tenta uma publicação de release (assunto de release
# ou execução manual); no modo contínuo, um push comum publica como pré-versão dev (o job version decide o
# número e espera o ci-ok do commit em wait-for-ci.sh).
#
# Regras:
#   - workflow_dispatch segue sempre: a execução manual e o ensaio do alerta não dependem do commit.
#   - push segue só se o assunto do commit de head é exatamente `chore: release x.y.z` (SemVer sem sufixo)
#     ou se DEPLOY_MODE é `continuous`.
#   - qualquer outro evento não publica; evento vazio falha.
#   - no push, quem publica precisa estar na fila da produção. Os demais pushes encerram com publish=false.
#   - a continuous push (never a release, a manual run or the drill) whose commit is no longer the tip of the branch
#     ends with publish=false, green, so several merges in a row deploy once. Only when the tip has a newer Deploy run of
#     its own: a tip pushed with [skip ci] has none. An unreadable tip or run list deploys as before.
# A checagem é só pelo assunto; a validação de VERSION, tags e metadados continua na etapa version do Deploy.
set -euo pipefail

RELEASE_SUBJECT='^chore: release [0-9]+\.[0-9]+\.[0-9]+$'

event="${EVENT_NAME:-}"
message="${HEAD_MESSAGE:-}"
subject="${message%%$'\n'*}"
subject="${subject%$'\r'}"
mode="${DEPLOY_MODE:-release}"

case "$mode" in
  release | continuous) ;;
  *)
    echo "::error::DEPLOY_MODE deve ser 'release' ou 'continuous', veio '${mode}'. Confira a variável do repositório."
    exit 1
    ;;
esac

# Sem evento é erro de ligação no workflow, não "nada a publicar": falhar faz o notify avisar, em vez de um release
# ficar sem publicar em silêncio.
if [ -z "$event" ]; then
  echo "::error::EVENT_NAME vazio: o gate não sabe de que evento veio a execução."
  exit 1
fi

# Succeeds and prints the tip of the branch when a newer Deploy run will publish it instead of this commit. Any doubt
# (API error, unexpected answer, no such run) fails, and this run goes on.
superseded_by() {
  local repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}" sha="${HEAD_SHA:-${GITHUB_SHA:-}}" branch="${GH_BRANCH:-${GITHUB_REF_NAME:-}}"
  local run="${CURRENT_RUN_ID:-${GITHUB_RUN_ID:-}}" workflow="${DEPLOY_WORKFLOW:-deploy.yml}" tip newer
  [ -n "$repo" ] && [ -n "$sha" ] && [ -n "$branch" ] && [[ "$run" =~ ^[0-9]+$ ]] || return 1
  tip=$(gh api "repos/$repo/git/ref/heads/$branch" | jq -r '.object.sha // empty' | tr -d '\r') || return 1
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] && [ "$tip" != "$sha" ] || return 1
  newer=$(gh api "repos/$repo/actions/workflows/$workflow/runs?head_sha=$tip&event=push&branch=$branch&per_page=20" |
    jq -r --argjson run "$run" '[.workflow_runs[] | select(.id > $run)] | length' | tr -d '\r') || return 1
  [[ "$newer" =~ ^[1-9][0-9]*$ ]] || return 1
  echo "$tip"
}

queue="${PRODUCTION_QUEUE:-}"

publish=false
release_commit=false
case "$event" in
  workflow_dispatch)
    publish=true
    release_commit=true
    ;;
  push)
    if printf '%s\n' "$subject" | grep -Eq "$RELEASE_SUBJECT"; then
      release_commit=true
    fi
    publish="$release_commit"
    if [ "$mode" = continuous ]; then
      publish=true
    fi
    case "$publish:$queue" in
      true:true | false:true | false:false) ;;
      true:false)
        echo "::error::o push publica (release ou modo contínuo), mas ficou fora da fila da produção. Confira a triagem do Deploy."
        exit 1
        ;;
      *)
        echo "::error::PRODUCTION_QUEUE deve ser true ou false no push, veio '${queue}'."
        exit 1
        ;;
    esac
    ;;
esac

superseded=""
if [ "$event" = push ] && [ "$publish" = true ] && [ "$release_commit" = false ]; then
  case "${SKIP_SUPERSEDED:-on}" in
    on)
      if superseded=$(superseded_by); then
        publish=false
      else
        superseded=""
      fi
      ;;
    off) ;;
    *) echo "::warning::SKIP_SUPERSEDED must be on or off, got '${SKIP_SUPERSEDED}': this push deploys." ;;
  esac
fi

if [ -n "$superseded" ]; then
  echo "::notice::this commit is no longer the tip of the branch: the deploy of ${superseded:0:12} carries it, nothing is published here."
elif [ "$publish" = "true" ]; then
  if [ "$release_commit" = "true" ]; then
    echo "::notice::o commit de head é um release (ou a execução é manual): a publicação de release segue."
  else
    echo "::notice::modo contínuo: o push comum segue para a publicação como pré-versão dev."
  fi
else
  echo "::notice::o commit de head não é um release (chore: release x.y.z): nada é publicado nesta execução."
fi

echo "publish=$publish"
echo "release_commit=$release_commit"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "publish=$publish"
    echo "release_commit=$release_commit"
  } >> "$GITHUB_OUTPUT"
fi
