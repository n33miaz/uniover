# Canal de produção e deploy

A `develop` é a branch de produção e recebe as entregas por rebase. A `main` fica parada para entregas.
O [ADR 0019](../adr/0019-production-flow.md) descreve a preparação de versão, a Nightly, o Deploy e o Release.

## Qual branch está em produção

O valor `production_ref` em [apps/agent/tools/update-channel.json](../apps/agent/tools/update-channel.json),
publicado na `main`, escolhe entre `develop`, `main` e `homolog`. O deploy, o instalador do Windows e a
auto-atualização dos agentes leem essa escolha. O destino de deploy no GitHub continua sendo o ambiente
`production`; prepare e valide a branch de destino antes de mudar o valor. Veja os detalhes em
[apps/agent/README.md](../apps/agent/README.md).

## Modos do deploy

As variáveis abaixo ficam em Settings → Secrets and variables → Actions → Variables e valem para o
[Deploy](../.github/workflows/deploy.yml).

| Variável | Padrão | O que faz |
|---|---|---|
| `DEPLOY_MODE` | `release` | `release` publica só no merge de versão, como no ADR 0019. `continuous` publica a web e a API em todo push verde na branch de produção, como pré-versão `X.Y.Z-dev.<execução>`, com as migrations antes do código novo. |
| `DEPLOY_WAIT_CI` | `on` | Com `off`, o deploy contínuo consulta a execução de push uma vez, só para saber se ela já terminou vermelha. Um commit pode entrar no ar antes de essa execução terminar; a conferência é a execução do pull request. |
| `DEPLOY_DAST` | `always` | Com `release`, a varredura de segurança roda só nas versões. |

Nos dois modos o Release, o manifesto assinado e a atualização dos agentes continuam exclusivos das versões. O CI
verde é conferido de novo logo antes de migrar e do deploy hook, e a imagem guarda os arquivos com hash do build que
está no ar que batem com a revisão do `sw.js` dele (`RETAIN_LIVE_URL`, `RETAIN_LIVE_SECONDS`).

Veja o [ADR 0035](../adr/0035-deploy-continuo-opcional.md).
