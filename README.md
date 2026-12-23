<div align="center">
  <img width="100%" alt="UniOver" src="https://github-stats-api-rfi2.onrender.com/api/banner?title=UniOver&subtitle=One%20app%20for%20home%20and%20training&title_color=98C4A3&text_color=c9d1d9&v=1" />
</div>

<div align="center">

![License](https://img.shields.io/badge/license-All%20Rights%20Reserved-98C4A3?style=flat-square)
![.NET](https://img.shields.io/badge/.NET-10-98C4A3?style=flat-square)
![Angular](https://img.shields.io/badge/Angular-22-98C4A3?style=flat-square)
![Python](https://img.shields.io/badge/Python-3.14-98C4A3?style=flat-square)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-98C4A3?style=flat-square)

</div>

<br/>

<div align="center">
  <h1>UniOver</h1>
  <p><em>Um app só para a casa e o treino: TV, treino, saúde, monitor, rede, backup e avisos.</em></p>
</div>

UniOver é um app pessoal (PWA) que reúne em um lugar o que antes eram vários apps soltos. O celular fala com
uma API na nuvem, e um agente Python nos aparelhos de casa executa os comandos (por exemplo, controlar a TV).
Cada assunto é um **módulo** com fronteiras rígidas, de modo que qualquer um possa virar um deploy separado
no futuro.

O código é **público para leitura e avaliação técnica**, com todos os direitos reservados. Veja
[Licença](#licença).

## Módulos

| Módulo | O que faz | Quando |
|---|---|---|
| Conta (`Identity`) | usuário, sessões, passkey de confirmação | primeira versão |
| Aparelhos (`Devices`) | agentes pareados, tokens, presença, [controle e tela do PC](adr/0021-controle-e-tela-do-pc-em-devices.md) | primeira versão |
| TV (`Tv`) | comandos e estado da TV, atalhos | primeira versão |
| Treino (`Training`) | catálogo, fichas, sessões, séries e progresso | em seguida |
| Compras (`Shopping`) | lista compartilhada, categorias, sugestões, histórico e compras em grupo | primeira versão |
| Saúde (`Health`) | saúde dos agentes e da API, linha do tempo | depois |
| Monitor (`Monitor`) | monitor dos serviços na internet | depois |
| Rede (`Network`) | rede da casa | depois |
| Backup (`Backup`) | backup de fotos (Android primeiro) | depois |
| Avisos (`Notifications`) | Web Push e central de avisos | depois |

A página pública `/instalar` mostra como instalar o app no Android, no iPhone, no Windows e no Mac.

## Arquitetura

- **Monólito modular:** um processo (.NET 10) compõe os módulos e serve o PWA na mesma origem.
- **Fatias verticais e portas e adaptadores** dentro de cada módulo; módulos só se falam pela API pública
  (`*.Contracts`) ou por eventos.
- **Postgres (Neon)** com um schema e um `DbContext` por módulo, sem chave estrangeira entre módulos.
- **Eventos** por uma porta própria, com outbox no Postgres; um broker entra depois, só trocando o adaptador.
- **Agente local** em Python que disca para fora por WebSocket (nunca abre porta); MQTT é um adaptador futuro.
- **Contratos** em `contracts/` (OpenAPI e JSON Schema/AsyncAPI) são a fonte de verdade entre as linguagens.
- **PWA em Angular 22** com Workbox e fila offline, servido pela própria API.
- **Segurança:** senha, JWT curto, refresh rotativo em cookie, passkey para ação perigosa, token por dispositivo.

As decisões e os motivos estão em [`adr/`](adr/README.md).

## Estrutura do monorepo

```
uniover/
├─ apps/
│  ├─ api/      API .NET 10: solução, módulos e testes
│  ├─ web/      PWA Angular 22
│  ├─ agent/    agente local Python 3.14
│  ├─ mobile/   app Android (Capacitor) que abre o site
│  ├─ tv-launcher/   tela inicial da TV (Android, Kotlin)
│  └─ windows-installer/   instalador do agente para Windows
├─ contracts/   contratos entre linguagens (HTTP e agente)
├─ adr/         decisões de arquitetura
├─ assets-third-party/   material de terceiros com licença própria
├─ Dockerfile   imagem única (web + API)
├─ LICENSE  README.md  SECURITY.md
```

## Como rodar

Cada app roda e testa sozinho a partir da raiz do repositório.

```bash
# API (.NET 10)
cd apps/api && dotnet test --solution UniOver.slnx

# PWA (Angular 22)
npm --prefix apps/web ci && npm --prefix apps/web start

# Agente (Python 3.14, uv)
uv --directory apps/agent run pytest

# Tela inicial da TV (JDK 21 e Android SDK)
cd apps/tv-launcher && ./gradlew testDebugUnitTest assembleRelease

# Uma suíte só no GitHub Actions (api-part, web-unit, e2e ou agent; api-part exige -f filter=<parte>)
gh workflow run suite.yml --ref <branch> -f suite=web-unit
```

## Canal de produção

A `develop` é a branch de produção e recebe as entregas por rebase. A `main` fica parada para entregas.
O [ADR 0019](adr/0019-production-flow.md) descreve a preparação de versão, a Nightly, o Deploy e o Release.

O valor `production_ref` em [apps/agent/tools/update-channel.json](apps/agent/tools/update-channel.json),
publicado na `main`, escolhe entre `develop`, `main` e `homolog`. O deploy, o instalador do Windows e a
auto-atualização dos agentes leem essa escolha. O destino de deploy no GitHub continua sendo o ambiente
`production`; prepare e valide a branch de destino antes de mudar o valor. Veja os detalhes em
[apps/agent/README.md](apps/agent/README.md).

A variável de repositório `DEPLOY_MODE` (Settings → Secrets and variables → Actions → Variables) escolhe o
modo do [Deploy](.github/workflows/deploy.yml): `release` (padrão) publica só no merge de versão, como no
ADR 0019; `continuous` publica a web e a API em todo push verde na branch de produção, como pré-versão
`X.Y.Z-dev.<execução>`, com as migrations antes do código novo. Nos dois modos o Release, o manifesto
assinado e a atualização dos agentes continuam exclusivos das versões. O CI verde é conferido de novo
logo antes de migrar e do deploy hook, e a imagem guarda os arquivos com hash do build que está no ar
que batem com a revisão do sw.js dele (`RETAIN_LIVE_URL`, `RETAIN_LIVE_SECONDS`). Duas variáveis encurtam o deploy contínuo. `DEPLOY_WAIT_CI` (`on`
por padrão): com `off`, o deploy consulta a execução de push uma vez, só para se ela já terminou vermelha, e um
commit pode entrar no ar antes de a própria execução de push terminar; a conferência é a execução do pull
request. `DEPLOY_DAST` (`always` por padrão): com `release`, a varredura de segurança roda só nas versões.
Veja o [ADR 0035](adr/0035-deploy-continuo-opcional.md).

## Segurança

Para reportar uma vulnerabilidade, leia a [política de segurança](SECURITY.md). Não abra issue pública.

## Licença

Proprietária, com código à vista e todos os direitos reservados. Veja [LICENSE](LICENSE). O material em
`assets-third-party/` segue as licenças próprias de cada fonte.
