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
# A checagem é só pelo assunto; a validação de VERSION, tags e metadados continua no job version do Deploy.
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

if [ "$publish" = "true" ]; then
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
