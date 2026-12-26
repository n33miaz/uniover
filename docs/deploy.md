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
| `DEPLOY_IMAGE` | `off` | Com `off`, o host constrói o `Dockerfile` a cada deploy. Com `registry`, o Actions constrói a imagem e o host só a baixa. Outro valor avisa e vale `off`. |
| `DEPLOY_IMAGE_KEEP` | `20` | Quantas das imagens mais novas ficam no registro, de 2 a 100. A que está no ar e a de `DEPLOY_IMAGE_PANEL` sempre ficam. |
| `DEPLOY_IMAGE_PANEL` | vazio | A tag da imagem definida no painel do host: o commit completo, com 40 caracteres hexadecimais minúsculos. Essa imagem nunca é apagada. Muda junto com a imagem do painel. Vazia, inválida ou com uma tag que não está no registro, nenhuma imagem antiga é apagada e a execução avisa. |

Nos dois modos o Release, o manifesto assinado e a atualização dos agentes continuam exclusivos das versões. O CI
verde é conferido de novo logo antes de migrar e do deploy hook, e a imagem guarda os arquivos com hash do build que
está no ar que batem com a revisão do `sw.js` dele (`RETAIN_LIVE_URL`, `RETAIN_LIVE_SECONDS`).

## Publicar uma imagem pronta

Com `DEPLOY_IMAGE=registry`, o job `image` constrói a imagem depois do `gate` e a envia para
`ghcr.io/<dono>/<repositório>` com o commit como tag. O `migrate` espera por ela antes de tocar o banco. O deploy hook recebe essa imagem pelo digest (`imgURL`), e a espera
pelo commit em `/health/version` é a mesma. Se a construção falha, nada é migrado e o hook não é chamado.

O hook de um serviço ligado ao repositório recebe `ref`, e o de um serviço ligado a uma imagem recebe `imgURL`. Por isso a
variável e a origem no painel do host mudam juntas, sem nenhum deploy entre uma e outra.

**Ligar:**

1. Rode `gh workflow run deploy.yml --ref <branch de produção> -f image_only=true`. A execução só constrói e envia a
   imagem: não migra, não chama o hook e não cria Release. Na primeira vez ela cria o pacote.
2. Confira a visibilidade do pacote. Se ele for privado, cadastre no host uma credencial que só leia pacotes, ou
   torne-o público.
3. No painel do host, troque a origem do serviço para a imagem que o resumo da execução mostra, com a tag do commit no lugar
   do digest: `ghcr.io/<dono>/<repositório>:<commit>`. A parte antes da tag precisa ser a mesma que o workflow envia. Mantenha as variáveis de ambiente, a porta, `/health/live` como
   verificação e a pausa de encerramento, e confira se a URL do deploy hook continua a do segredo.
4. Crie a variável `DEPLOY_IMAGE_PANEL` com a tag dessa imagem, que é o commit completo da execução do passo 1. Sempre que
   trocar a imagem no painel, troque a variável junto.
5. Crie a variável `DEPLOY_IMAGE` com o valor `registry`.

**Voltar:** no painel, ligue o serviço de novo ao repositório e ao `Dockerfile`, e ponha `DEPLOY_IMAGE` em `off` (ou apague
a variável). As imagens que já estão no registro podem ficar. Para voltar só o código, escolha no painel uma imagem
anterior e ponha a tag dela em `DEPLOY_IMAGE_PANEL`; o banco não volta junto.

**Imagens antigas:** cada deploy apaga as que passam de `DEPLOY_IMAGE_KEEP`, menos a do commit que está no ar e a
do painel (`DEPLOY_IMAGE_PANEL`). Sem conseguir ler esse commit, ou sem saber qual é a imagem do painel, não apaga nenhuma.
Uma versão sem tag (o mesmo commit construído de novo) também fica, porque o host pode ainda usá-la pelo digest. Uma falha nessa limpeza só gera um aviso.

**Se a imagem do painel sumiu do registro,** o deploy hook responde 400 a todo deploy, mesmo com a imagem nova pronta. Para
trazê-la de volta, rode de novo a execução que só construiu a imagem daquele commit: `gh run rerun <execução>`. Ela envia a
imagem com a mesma tag, e o painel não muda. O GitHub aceita isso até 30 dias depois da execução original. Passado o prazo,
repita os passos 1, 3 e 4 com uma imagem nova: o workflow só constrói na branch de produção, e uma branch criada no commit
antigo não gera a imagem.

**Nenhum segredo entra na imagem.** Ela pode ser baixada por qualquer pessoa. O único argumento que o workflow passa é o
commit, e todo `ARG` e `ENV` aparece no histórico da imagem. Senhas e chaves ficam nas variáveis de ambiente do host, e o
[.dockerignore](../.dockerignore) deixa fora do build os arquivos `.env`, `.secrets` e de chaves.

Veja o [ADR 0035](../adr/0035-deploy-continuo-opcional.md).
