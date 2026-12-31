# 0035. Deploy contínuo opcional pela `develop`

- **Status:** Proposto
- **Data:** 13/12/2026 (ajustado em 14, 15, 16 e 25/12/2026; condensado em 22/12/2026)

## Contexto

O [ADR 0019](0019-production-flow.md) só publica a produção no merge de versão. O dono usa a `develop` como produção no
dia a dia: entre 0.82.0 e 0.83.0 mais de 200 commits integrados não chegaram ao PWA do telefone. O primeiro deploy
contínuo levava 11,9 min do push ao fim, quase metade esperando o CI; em 15/12, sem fila, levou 3,8 min.

## Decisão

- `DEPLOY_MODE=release` (padrão) mantém o ADR 0019. Com `continuous`, todo push na branch de produção publica web e API
  como `X.Y.Z-dev.<execução>` pelo [Deploy](../.github/workflows/deploy.yml). Release, launcher, manifesto e atualização
  dos agentes continuam só nas versões.
- No modo contínuo, o `migrate` gera os bundles enquanto o CI roda e espera o `ci-ok` antes de tocar o banco; o `deploy` reconfere antes do
  hook. Vale como prova um CI verde de PR do próprio repositório sobre a mesma árvore git e com o mesmo `ci.yml`; uma
  execução de push vermelha sempre vence. Sem migration nova desde o último `migrate` verde, não há bundles.
- Uma execução só atesta uma árvore quando o próprio commit de cabeça dela tem essa árvore. Custo: um PR atrás da
  `develop` não serve de prova, e o deploy espera a execução de push.
- As migrations seguem antes do código novo, e a fila de produção não cancela execuções. Um push que já não é a ponta,
  quando a ponta tem a própria execução, para verde no `gate`, salvo se a última publicação passou de
  `DEPLOY_MAX_STALE_MINUTES`.
- A imagem retém os arquivos com hash do build no ar, lidos do `sw.js`, para uma aba aberta não perder rotas.
- `DEPLOY_IMAGE=registry` constrói a imagem no job `image`, ao lado do `migrate`, que espera por ela antes de tocar o banco.
  O host só a baixa, pelo digest. Uma construção que falha não migra nem chama o hook. O padrão `off` deixa a construção no host.

## Operação

Variáveis do repositório, lidas a cada execução, sem mudança de código:

| Variável (padrão) | Efeito |
| --- | --- |
| `DEPLOY_MODE` (`release`) | `continuous` liga o deploy a cada push |
| `DEPLOY_WAIT_CI` (`on`) | `off`: consulta o push uma vez e só para se já estiver vermelho; deixa sem efeito a prova da árvore e o intervalo do CI |
| `DEPLOY_DAST` (`always`) | `release`: varredura só nas versões |
| `DEPLOY_SKIP_SUPERSEDED` (`on`) | `off`: publica cada push |
| `DEPLOY_MAX_STALE_MINUTES` (20, de 0 a 1440) | idade da última publicação a partir da qual um push que já não é a ponta publica assim mesmo, nunca sobre um mais novo; `0` desliga |
| `DEPLOY_SKIP_UNCHANGED_MIGRATIONS` (`on`) | `off`: sempre gera e aplica os bundles |
| `DEPLOY_REUSE_CI_TREE` (`on`) | `off`: só a execução de push vale como prova |
| `DEPLOY_CI_POLL_SECONDS` (10), `DEPLOY_HEALTH_POLL_SECONDS` (5) | intervalos de consulta do CI e do `/health/version` |
| `DEPLOY_IMAGE` (`off`) | `registry`: a imagem sai pronta do Actions; valor inválido avisa e vale `off` |
| `DEPLOY_IMAGE_KEEP` (20, de 2 a 100) | imagens mais novas que ficam no registro; a que está no ar sempre fica |
| `CI_TREE_RETENTION_DAYS` (7, de 1 a 90) | validade da prova da árvore |

- A retenção do build no ar usa os argumentos do [Dockerfile](../Dockerfile) `RETAIN_LIVE_URL` (vazio desliga) e
  `RETAIN_LIVE_SECONDS` (180).
- **Depois de o banco voltar no tempo** (restauração no Neon, reset de branch, rollback com `efbundle`): use
  `DEPLOY_SKIP_UNCHANGED_MIGRATIONS=off` e publique (próximo push, ou "Re-run all jobs" do deploy da ponta) até um
  `migrate` terminar. A execução manual segue o caminho de release: não migra se o `VERSION` já tem tag em outro commit.
- **Ligar e desligar a imagem pronta:** a variável e a origem do serviço no painel do host mudam juntas, sem deploy no
  meio; os passos estão em [docs/deploy.md](../docs/deploy.md).
- **Voltar atrás:** reverta na `develop`, ou reexecute o deploy antigo com `DEPLOY_SKIP_SUPERSEDED=off`.
- **Deploy em cerca de cinco minutos:** integre o PR já atualizado sobre a `develop`, com o CI verde.

## Consequências

- Um PR integrado chega ao telefone sem esperar a versão, e uma migration ruim também: expand/contract vale a cada push.
- Com `DEPLOY_WAIT_CI=off`, um commit pode migrar e entrar no ar sem o próprio CI (um push direto, sem CI nenhum). O
  vermelho posterior não desfaz nada. Com `on`, merges mais rápidos que o CI adiam o deploy até uma pausa.
- Com `DEPLOY_IMAGE=registry`, o deploy deixa de gastar os minutos de construção do host e passa a esperar a construção no Actions e a
  depender do registro do GitHub. A imagem é pública: só o commit entra como argumento, e nenhum segredo entra nela.
- A retenção é de melhor esforço e cobre um deploy para trás, além das últimas versões publicadas.

## Alternativas consideradas

`workflow_run` do CI (roda o workflow da branch padrão e perde o contexto do push); commit automático de `VERSION`; um
Release por push (inundaria o canal dos agentes); aceitar o CI do PR com árvore diferente; hook antes do CI terminar.

## O que mudaria a decisão

Rever se migrations ruins chegarem à produção por esse caminho, se o dono deixar de usar a `develop` no dia a dia, ou se
a fila e os bundles voltarem a dominar o tempo de deploy (bundles em paralelo por módulo não foram medidos).
