# 0035. Deploy contínuo opcional pela `develop`

- **Status:** Proposto
- **Data:** 13/12/2026

## Contexto

O [ADR 0019](0019-production-flow.md) publica a produção só no merge de versão (`chore: release x.y.z`);
os outros pushes param no `gate`, com a execução verde, sem migrar nem publicar. O dono usa a `develop`
como produção no dia a dia: entre 0.82.0 e 0.83.0 mais de 200 commits foram integrados e nenhum chegou ao
PWA do telefone, porque o aviso de atualização só aparece depois de um deploy de verdade.

## Decisão

- A variável de repositório `DEPLOY_MODE` escolhe o modo do
  [Deploy](../.github/workflows/deploy.yml). Sem ela, ou com `release`, vale o fluxo do ADR 0019 sem
  mudança: só o commit de release publica.
- Com `continuous`, todo push na branch de produção publica a web e a API como pré-versão
  `X.Y.Z-dev.<número da execução>`, em que `X.Y.Z` é o `VERSION` do commit. O job `version` espera o
  check `ci-ok` do próprio commit terminar verde
  ([wait-for-ci.sh](../.github/scripts/wait-for-ci.sh)) antes de migrar; com o CI vermelho ou fora do
  prazo a execução falha e o `notify` abre a issue de deploy.
- As migrations continuam rodando antes do código novo, e a fila de produção continua processando uma
  execução por vez, sem cancelar nenhuma (`cancel-in-progress: false`).
- Release, launcher, assinatura do manifesto do agente, `publish` e web-assets continuam exclusivos da
  publicação de release (commit de versão ou execução manual com versão nova): a atualização dos agentes
  e o "latest" só mudam em versões.
- A pré-versão dev identifica o deploy na esteira (saídas, logs e `notify`); o `/health/version` segue
  confirmando o deploy pelo commit publicado.

## Consequências

- Um PR integrado chega ao telefone no deploy seguinte, sem esperar a próxima versão.
- Mais deploys significam mais migrations em produção: uma migration ruim na `develop` entra no ar mais
  cedo. A regra de migrations retrocompatíveis (expand/contract) do ADR 0019 passa a proteger cada push,
  e não só os releases.
- Todo push verde na branch de produção ocupa a fila de produção e roda migrations; pushes com CI
  vermelho falham a execução de deploy e abrem a issue de aviso.
- Trocar o modo não exige mudança de código nem novo deploy: a variável vale a partir da execução
  seguinte.

## Alternativas consideradas

- **Disparar o Deploy pelo evento `workflow_run` do CI:** o gatilho executa o workflow da branch padrão e
  perde o contexto do push; esperar o `ci-ok` dentro da própria execução mantém uma execução por push.
- **Reescrever o `VERSION` num commit automático de deploy:** criaria commits de máquina na produção e
  mesmo assim não mudaria a versão embutida no assembly da API.
- **Um Release por push:** inundaria o canal de atualização dos agentes, que leem o Release "latest".
