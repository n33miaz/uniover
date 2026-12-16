# 0035. Deploy contínuo opcional pela `develop`

- **Status:** Proposto
- **Data:** 13/12/2026
- **Adendo:** 14/12/2026 — deploy em cerca de cinco minutos (seção no fim). O adendo substitui o trecho da Decisão em que
  o `version` espera o `ci-ok` antes de migrar: a espera passou para o `migrate`.
- **Adendo:** 15/12/2026 — deploy sem esperas: a espera do CI e a varredura passam a ser opcionais.
- **Adendo:** 16/12/2026 — fila mais curta (última seção): commits substituídos não ocupam runners nem a fila.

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

## Adendo (14/12/2026): deploy em cerca de cinco minutos

### Medição de partida

Em 14/12, medido na execução 49339320782 (push de `5a83f6bc`), um deploy levava 11,9 min do push ao fim, com o serviço no ar aos 10,7 min. O `version` levava 5,3 min,
dos quais 5,1 esperando o `ci-ok` da execução de push; o `migrate` 3,5 min (bundles 2,85 min); o `deploy` 1,6 min, quase
todo a pausa fixa de 90 s antes de consultar o `/health/version`; o `dast` 1,1 min depois do deploy. A troca real no
Render, medida consultando o `/health/version` a cada 5 s, levou 63 s e 128 s em dois deploys de 14/12.

### Decisão

- **A espera do CI vai para o `migrate`, depois do build.** O `version` só registra `ci_required` e termina; o
  `migrate` confere se há migration nova, gera os bundles enquanto o CI roda e só então espera o `ci-ok` (prazo de
  50 min), antes de aplicar. O `deploy` reconfere antes do hook. Nada toca o banco nem o Render sem o CI verde, e as
  migrations continuam antes do código novo.
- **Sem migration nova, sem bundles.** [migrations-changed.sh](../.github/scripts/migrations-changed.sh) compara o
  commit com o da última execução do Deploy nesta branch cujo `migrate` (última tentativa) terminou verde: o banco já
  tem tudo daquele commit. Não basta `HEAD^`, porque um merge com rebase chega com vários commits. Contam os caminhos
  que mudam o que os bundles aplicam (`Persistence/` dos módulos, `UniOver.BuildingBlocks.Persistence`, `.csproj` dos
  módulos, versões centrais de pacotes, SDK, scripts dos bundles, o próprio `deploy.yml`). Na dúvida gera e aplica: sem
  execução de referência, erro de API ou referência que não é ancestral do commit. O cache guarda os pacotes NuGet
  (com os runtime packs do bundle autocontido) e o `dotnet-ef`. A limpeza da auditoria segue em toda publicação.
- **Árvore já testada vale como CI verde.** O `ci-ok` verde de uma execução de pull request publica o artefato
  `ci-ok-tree-<hash da árvore git>` da árvore que testou (o commit de merge de teste). O
  [wait-for-ci.sh](../.github/scripts/wait-for-ci.sh) aceita essa prova, enquanto a execução de push não terminou,
  quando: a árvore do commit de produção é a mesma (mesmo hash, logo bytes idênticos, inclusive o `ci.yml` que rodou),
  o artefato não expirou, a execução é do `ci.yml` deste repositório com a cabeça no mesmo repositório (fork não
  vale), o `ci.yml` no commit de cabeça dela é o mesmo blob do `ci.yml` do commit de produção e a última tentativa do
  `ci-ok` dela está verde. Uma execução de push do mesmo commit que terminou vermelha
  sempre vence. Sem prova, vale a espera de antes.
- **O `deploy` consulta o `/health/version` a cada 5 s desde o hook**, sem a pausa fixa: só o commit deste push
  confirma a troca, então a versão anterior nunca passa por nova. A espera do CI consulta a cada 10 s.
- **O `dast` segue depois do deploy**, fora do tempo até o ar, e a falha dele continua abrindo a issue pelo `notify`.
- Cada escolha é variável de repositório com padrão: `DEPLOY_SKIP_UNCHANGED_MIGRATIONS` (`on`),
  `DEPLOY_REUSE_CI_TREE` (`on`), `DEPLOY_CI_POLL_SECONDS` (10), `DEPLOY_HEALTH_POLL_SECONDS` (5) e
  `CI_TREE_RETENTION_DAYS` (7).

### Por que a árvore reaproveitada não enfraquece a garantia

A garantia é "a produção só roda uma árvore que passou no CI". O hash da árvore git identifica o conteúdo inteiro: o
código, os testes e as definições do CI que a execução de PR rodou são os mesmos que a execução de push rodaria. O
seletor de jobs por caminho compara com a base do PR e não com o commit anterior da `develop`; com a árvore idêntica
as duas bases só diferem se a `develop` andou e voltou ao mesmo conteúdo, e os jobs pulados foram pulados porque o
conteúdo daqueles caminhos é o mesmo da base. A exceção são os pulos que dependem do evento ou do nome da branch de
origem: o PR de versão do release-please pula o `e2e-smoke`, que a execução de push roda, então esse PR não publica a
prova e o push espera o próprio CI. A prova vem só de execuções deste repositório: num fork, quem abre o PR
controla o que a execução sobe. O mesmo vale para um PR do próprio repositório: a execução de pull request roda o
`ci.yml` do PR, que escolhe o nome do artefato. Por isso a prova só vale quando o `ci.yml` no commit de cabeça da
execução é o mesmo blob do `ci.yml` do commit de produção: quem só pode abrir branches não forja a prova de uma árvore
com outro `ci.yml`, e um `ci.yml` forjado que entre na árvore publicada já comprometeria a execução de push também. A
execução de push continua rodando e o resultado dela fica no commit.

### Tempo esperado do merge até o ar

Com os tempos medidos acima (CI de push de 5,1 min, bundles de 1,8 a 2,9 min, troca no Render de 1,0 a 2,1 min):

| Cenário | Até o ar |
| --- | --- |
| Árvore reaproveitada, sem migration | cerca de 2 a 3 min |
| Árvore reaproveitada, com migration | cerca de 4 a 6,5 min |
| Sem reaproveitamento, sem migration | CI de push + cerca de 1,2 a 2,6 min (6,3 a 7,7 min com o CI de 5,1 min) |
| Sem reaproveitamento, com migration | o mesmo, mais cerca de 7 s de aplicação (o build cabe dentro do CI) |

### Consequências

- O tempo de cinco minutos depende do reaproveitamento, e ele só acontece quando o último CI verde do PR rodou sobre a
  `develop` em que o PR entra. Em 14/12, 3 dos 20 últimos merges estavam nessa situação: integrar o PR atualizado
  (rebase sobre a `develop` e CI verde antes do merge) é o que leva o caso comum a cinco minutos. Sem isso, o piso é a
  duração do CI de push (5 a 10 min, conforme as partes de integração da API).
- Uma mudança de modelo sem migration fora de `Persistence/` não gera bundles; quem a barra são os testes
  `HasPendingModelChanges` do CI, não o deploy.
- O pulo dos bundles supõe que o banco tem tudo do último commit migrado. Depois de o banco voltar no tempo
  (restauração para um ponto anterior no Neon, reset de branch, rollback manual com um `efbundle`), o próximo deploy
  precisa aplicar todas as migrations. Uma execução manual do Deploy (`workflow_dispatch`) sempre gera e aplica
  (`ALWAYS_BUILD_EVENTS` do script), mas só publica no modo contínuo, ou no modo release quando a ponta da branch é o
  próprio commit da tag (redeploy): a trava de versão do `version` continua valendo e não ganha exceção. Fora desses
  casos, `DEPLOY_SKIP_UNCHANGED_MIGRATIONS=off` até o próximo deploy terminar o `migrate`.
- Com o reaproveitamento, o deploy pode terminar antes da execução de push; se ela ficar vermelha depois, o commit
  no ar já passou no CI do PR, e o vermelho aparece no commit e trava a reexecução do mesmo deploy.
- A espera mais curta consulta mais a API: 1 a 2 chamadas a cada 10 s e até 19 nas três primeiras consultas, que
  procuram a prova da árvore (o `ci.yml` do commit, a lista de artefatos e até cinco execuções, com três chamadas
  cada), dentro do limite de
  1.000 por hora do token do workflow em esperas de até cerca de 50 min.

### Alternativas consideradas

- **Aceitar o CI verde do PR sem árvore idêntica:** testaria outra combinação de código que a do ar; enfraquece a
  garantia.
- **Gerar os bundles em paralelo, um por módulo:** os cinco projetos compartilham `UniOver.BuildingBlocks.Persistence`
  e o build concorrente disputaria os mesmos arquivos de saída; não medido, fica para depois.
- **Disparar o hook do Render antes do CI terminar:** o código entraria no ar antes do CI verde e antes das
  migrations.

## Adendo (15/12/2026): deploy sem esperas

### Medição de partida

Em 15/12, no modo contínuo, um deploy sem fila levou 3,8 min do push ao fim (execução 49664324612, de 22:33:10 a
22:36:55 UTC). Outros três levaram de 21 a 32 min:

| Execução | Total | Onde foi o tempo |
| --- | --- | --- |
| 49665586121 | 21,3 min | 10,8 min no `migrate` à espera do `ci-ok` da execução de push; 6,2 min à espera de runner |
| 49666242599 | 24,3 min | 17,7 min na fila, atrás da execução acima; 3,3 min à espera de runner |
| 49668600792 | 31,9 min | 11,1 min na fila; 13,8 min à espera de runner; 2,9 min nos bundles de migration |

Uma espera pelo CI segura também os deploys de trás, porque a fila da produção é única. O `dast` ocupou essa fila por
1,3 a 2,1 min em cada execução, contando a espera pelo runner.

### Decisão

- **`DEPLOY_WAIT_CI`** (`on` por padrão, ou `off`; outro valor é erro). Com `off`, o `migrate` e o `deploy` consultam a
  execução de push uma única vez. Se o `ci-ok` dela já terminou sem sucesso, o deploy falha como antes. Se ela ainda não
  terminou ou nem começou, o deploy segue com um aviso; se a consulta falhar, segue com um alerta na execução.
- **`DEPLOY_DAST`** (`always` por padrão, ou `release`). Com `release`, o `dast` roda só nas publicações de versão e o
  deploy contínuo libera a fila logo depois do `deploy`. Outro valor mantém a varredura em todo deploy.
- O `notify` conta três jobs, e não quatro, para fechar a issue quando o deploy contínuo pulou o `dast`. Uma issue
  aberta pelo próprio `dast` só fecha depois de uma varredura verde.
- Continuam iguais: as migrations antes do código novo, a ordem de release, launcher, manifesto e `publish`, e a fila
  que nunca cancela.

### Consequências

- **Com `DEPLOY_WAIT_CI=off`, um commit pode migrar o banco e entrar no ar antes de a própria execução de push
  terminar.** A conferência passa a ser a execução do pull request. Ela pode ter testado uma `develop` mais antiga: dois
  pull requests verdes que só quebram juntos chegam à produção, e o vermelho aparece depois, no commit. Um push direto,
  sem pull request, entra sem CI nenhum.
- Um `ci-ok` vermelho que chega depois do deploy não desfaz nada. Ele barra a reexecução daquele deploy; a correção é um
  commit novo, e uma migration já aplicada só se corrige com outra migration.
- Com `off`, `DEPLOY_REUSE_CI_TREE` e `DEPLOY_CI_POLL_SECONDS` não têm efeito.
- Com `DEPLOY_DAST=release`, um problema que só a varredura passiva vê fica no ar até a versão seguinte.
- As duas variáveis valem a partir dos próximos jobs; apagá-las volta ao comportamento anterior, sem mudança de código.

## Adendo (16/12/2026): fila mais curta

### Medição de partida

Com runners livres, a execução 49694374672 levou 3 min 26 s, 1 min 20 s deles à espera do primeiro runner. Com a fila
cheia, a 49696030629 levou 10 min 43 s, e o job `deploy` só 1 min 23 s: o `gate` esperou 3 min 6 s por um runner, o
`channel` 2 min 1 s e o `notify` 2 min 23 s, com a fila da produção parada atrás dele.

### Decisão

- **Commit substituído não faz deploy.** No modo contínuo, um push que já não é a ponta da branch para no `gate`, verde,
  quando a ponta tem a própria execução do Deploy: vários merges seguidos publicam uma vez. Nunca vale para
  `chore: release`, execução manual ou ensaio do alerta. Se a ponta não puder ser lida, publica como antes.
  `DEPLOY_SKIP_SUPERSEDED=off` volta a publicar cada push.
- **`gate`, `channel` e `version` são um job só**, com um runner em vez de três. As saídas guardam o resultado de cada
  etapa, e o alerta continua dizendo qual falhou.
- **O `notify` só roda quando há o que dizer:** falha, alerta aberto, alerta que não pôde ser lido, release ou
  reexecução. Quem confere se há alerta é o último passo do `deploy`, só com leitura de issues.
- **O CI de push na `develop` cancela o do commit anterior**, menos o de um release. O seguinte escolhe os jobs pela
  diferença desde o último push cujo CI terminou ([ci-push-base.sh](../.github/scripts/ci-push-base.sh)), então nada do
  commit cancelado fica sem teste. Esse cancelamento não conta como CI vermelho no deploy. Com `DEPLOY_WAIT_CI=on` e sem
  a prova da árvore, o `migrate` para verde antes do banco, e essa execução não vira referência de migration.

### Consequências

- Reexecutar o deploy de um commit antigo já não o publica: para voltar atrás, reverta na `develop` ou use
  `DEPLOY_SKIP_SUPERSEDED=off` durante a reexecução.
- Com `DEPLOY_WAIT_CI=on`, merges mais frequentes que a duração do CI adiam o deploy até uma pausa.
