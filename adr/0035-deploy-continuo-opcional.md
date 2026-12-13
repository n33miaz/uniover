# 0035. Deploy contínuo opcional pela `develop`

- **Status:** Proposto
- **Data:** 13/12/2026

## Contexto

O [ADR 0019](0019-production-flow.md) publica a produção só no merge de versão (`chore: release x.y.z`); os outros
pushes param no `gate`, com a execução verde, sem migrar nem publicar. O dono usa a `develop` como produção no dia a
dia: entre 0.82.0 e 0.83.0 mais de 200 commits foram integrados e nenhum chegou ao PWA do telefone, porque o aviso de
atualização só aparece depois de um deploy de verdade.

## Decisão

- A variável de repositório `DEPLOY_MODE` escolhe o modo do [Deploy](../.github/workflows/deploy.yml). Sem ela, ou com
  `release`, vale o fluxo do ADR 0019 sem mudança: só o commit de release publica.
- Com `continuous`, todo push na branch de produção publica a web e a API como pré-versão `X.Y.Z-dev.<número da
  execução>`, em que `X.Y.Z` é o `VERSION` do commit. O job `version` espera o check `ci-ok` do próprio commit
  terminar verde ([wait-for-ci.sh](../.github/scripts/wait-for-ci.sh)) antes de migrar; com o CI vermelho ou fora do
  prazo a execução falha e o `notify` abre a issue de deploy. A mesma conferência se repete logo antes de migrar e
  logo antes do deploy hook: "Re-run failed jobs" reaproveita a aprovação do `version`, e uma tentativa nova do CI no
  mesmo commit pode ter terminado vermelha. Ela segue a decisão gravada pelo `version` naquele push (`ci_required`),
  não o modo do momento da reexecução.
- A pré-versão usa o mesmo validador SemVer do release (`readVersion` em
  [release-version.mjs](../scripts/release-version.mjs)) para o `VERSION` base.
- A imagem guarda também os arquivos com hash do build que está no ar, lidos do `sw.js` dele
  ([retain-live-assets.mjs](../.github/scripts/retain-live-assets.mjs)). O push contínuo mantém o `VERSION` da última
  release, e a retenção por Release pula justamente essa versão; sem isso uma aba aberta perderia os pedaços de rota
  carregados sob demanda depois de um deploy contínuo. É de melhor esforço, como a retenção por Release;
  `RETAIN_LIVE_URL` vazio desliga. Só entra arquivo de resposta 200 completa e do tipo certo, lida com o teto de bytes
  durante o download e dentro de um prazo total (`RETAIN_LIVE_SECONDS`, 180 s); o commit (`RENDER_GIT_COMMIT`) entra
  na chave do cache da etapa.
- As migrations continuam rodando antes do código novo, e a fila de produção continua processando uma execução por
  vez, sem cancelar nenhuma (`cancel-in-progress: false`).
- Release, launcher, assinatura do manifesto do agente, `publish` e web-assets continuam exclusivos da publicação de
  release (commit de versão ou execução manual com versão nova): a atualização dos agentes e o "latest" só mudam em
  versões.
- A pré-versão dev identifica o deploy na esteira (saídas, logs e `notify`); o `/health/version` segue confirmando o
  deploy pelo commit publicado.

## Consequências

- Um PR integrado chega ao telefone no deploy seguinte, sem esperar a próxima versão.
- Mais deploys significam mais migrations em produção: uma migration ruim na `develop` entra no ar mais cedo. A regra
  de migrations retrocompatíveis (expand/contract) do ADR 0019 passa a proteger cada push, e não só os releases.
- Todo push verde na branch de produção ocupa a fila de produção e roda migrations; pushes com CI vermelho falham a
  execução de deploy e abrem a issue de aviso.
- Trocar o modo não exige mudança de código nem novo deploy: a variável vale a partir da execução seguinte.
- A retenção do build no ar cobre um deploy para trás (mais as últimas versões publicadas): uma aba aberta antes de
  dois deploys contínuos seguidos, sem service worker ativo, ainda pode perder um pedaço de rota. O service worker
  guarda a casca inteira e cobre o caso comum.
- O `notify` só fecha a issue com uma leitura dela que deu certo, e só conta os registros de falha que o próprio
  workflow escreveu: um comentário de pessoa não segura a issue aberta.

## Alternativas consideradas

- **Disparar o Deploy pelo evento `workflow_run` do CI:** o gatilho executa o workflow da branch padrão e perde o
  contexto do push; esperar o `ci-ok` dentro da própria execução mantém uma execução por push.
- **Reescrever o `VERSION` num commit automático de deploy:** criaria commits de máquina na produção e mesmo assim não
  mudaria a versão embutida no assembly da API.
- **Um Release por push:** inundaria o canal de atualização dos agentes, que leem o Release "latest".
- **Artefato por push para reter o build no ar:** seria um canal novo (o Render monta a imagem sozinho); ler o `sw.js`
  no ar com validação estrita, prazo total e o commit no cache fecha o mesmo com menos peças.
