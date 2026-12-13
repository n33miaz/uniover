#!/usr/bin/env bash
# Espera o check agregador do CI (ci-ok) do commit terminar verde antes de um deploy contínuo.
#
# Entrada (variáveis de ambiente):
#   GH_TOKEN          token para a API do GitHub (o github.token do workflow; precisa de actions: read).
#   GH_REPO           dono/repositório (padrão: GITHUB_REPOSITORY).
#   HEAD_SHA          commit consultado (padrão: GITHUB_SHA).
#   CHECK_NAME        nome do job agregador (padrão: ci-ok).
#   WORKFLOW          arquivo do workflow de CI (padrão: ci.yml).
#   GH_BRANCH         branch de produção do push (padrão: GITHUB_REF_NAME).
#   TIMEOUT_MINUTES   tempo máximo de espera (padrão: 50).
#   POLL_SECONDS      pausa entre consultas (padrão: 30).
#
# Saída: termina 0 quando o check completa com sucesso; termina 1 quando completa com outra conclusão,
# quando não termina verde dentro do prazo ou quando faltam GH_REPO/HEAD_SHA. Consulta com erro (rede,
# API) é transitória: o laço tenta de novo até o prazo. Vale a execução mais recente do check (a API pode
# trazer várias, por exemplo depois de um re-run). A decisão vem só da execução do WORKFLOW disparada por push na
# branch de produção, no HEAD_SHA: um ci-ok verde de pull request no mesmo commit não vale.
set -euo pipefail

check="${CHECK_NAME:-ci-ok}"
repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
sha="${HEAD_SHA:-${GITHUB_SHA:-}}"
workflow="${WORKFLOW:-ci.yml}"
branch="${GH_BRANCH:-${GITHUB_REF_NAME:-}}"
timeout_minutes="${TIMEOUT_MINUTES:-50}"
poll_seconds="${POLL_SECONDS:-30}"

if [ -z "$repo" ] || [ -z "$sha" ] || [ -z "$branch" ]; then
  echo "::error::wait-for-ci precisa de GH_REPO (ou GITHUB_REPOSITORY), HEAD_SHA (ou GITHUB_SHA) e GH_BRANCH (ou GITHUB_REF_NAME)."
  exit 1
fi
if ! printf '%s' "$timeout_minutes" | grep -Eq '^[0-9]+$' || ! printf '%s' "$poll_seconds" | grep -Eq '^[0-9]+$'; then
  echo "::error::TIMEOUT_MINUTES e POLL_SECONDS devem ser números inteiros, vieram '${timeout_minutes}' e '${poll_seconds}'."
  exit 1
fi

deadline=$(( $(date +%s) + timeout_minutes * 60 ))
attempt=0
echo "Aguardando o check '${check}' do commit ${sha:0:12} (prazo: ${timeout_minutes} min)."
while :; do
  attempt=$((attempt + 1))
  state=""
  # Primeiro a execução mais recente do ci.yml de push na branch de produção para o commit; sem ela, `pending`.
  # Depois o job agregador dela: `status conclusion` (conclusion vazia enquanto não completa), ou `pending`.
  run_id=""
  if run_id=$(gh api "repos/$repo/actions/workflows/$workflow/runs?head_sha=$sha&event=push&branch=$branch&per_page=20" |
    jq -r '(.workflow_runs // []) | if length == 0 then "" else (max_by(.id) | .id | tostring) end'); then
    if [ -z "$run_id" ]; then
      state="pending"
    elif ! state=$(gh api "repos/$repo/actions/runs/$run_id/jobs?filter=latest&per_page=100" |
      jq -r --arg name "$check" '(.jobs // []) | map(select(.name == $name)) | if length == 0 then "pending" else (max_by(.id) | .status + " " + (.conclusion // "")) end'); then
      state=""
    fi
  fi
  case "$state" in
    "completed success")
      echo "O check '${check}' terminou verde no commit ${sha:0:12} (consulta ${attempt})."
      exit 0
      ;;
    "completed "*)
      echo "::error::o check '${check}' terminou com a conclusão '${state#completed }' no commit ${sha:0:12}: o deploy contínuo não segue sem CI verde."
      exit 1
      ;;
    pending | queued | in_progress | "queued " | "in_progress ")
      ;;
    "")
      echo "A consulta ${attempt} falhou (API ou resposta inesperada); tentando de novo."
      ;;
    *)
      echo "A consulta ${attempt} devolveu '${state}'; tentando de novo."
      ;;
  esac
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::o check '${check}' não terminou verde no commit ${sha:0:12} em ${timeout_minutes} min."
    exit 1
  fi
  sleep "$poll_seconds"
done
