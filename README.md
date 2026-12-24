<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
  <img width="100%" alt="UniOver: um app só para a casa e o treino" src=".github/assets/banner-light.svg">
</picture>

[![CI](https://github.com/n33miaz/uniover/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/n33miaz/uniover/actions/workflows/ci.yml?query=branch%3Adevelop)
[![Versão](https://img.shields.io/github/v/release/n33miaz/uniover?label=vers%C3%A3o&color=2f7d4f)](https://github.com/n33miaz/uniover/releases/latest)
[![Licença: direitos reservados](https://img.shields.io/badge/licen%C3%A7a-direitos%20reservados-2f7d4f)](LICENSE)

[Abrir o app](https://uniover.onrender.com/) · [Arquitetura](#arquitetura) · [Como rodar](#como-rodar) · [Decisões](adr/README.md)

</div>

**O UniOver é um app pessoal (PWA) que junta em um lugar o controle da TV e do PC, o treino e as compras, para quem quer
cuidar da casa e do treino pelo celular.** O celular fala com uma API na nuvem, e um agente nos aparelhos de casa
executa os comandos.

**Estado:** em uso e em desenvolvimento ativo. O código é público só para leitura e avaliação técnica
([licença](#licença)).

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.svg">
  <img width="800" alt="Quatro séries de supino são concluídas enquanto o gráfico de progresso cresce até 54 kg" src=".github/assets/demo-light.svg">
</picture>

<sub>Desenho do treino e do progresso, com dados de teste.</sub>

</div>

## Telas

<table>
  <tr>
    <td align="center" width="25%"><img src=".github/assets/tela-home.webp" width="200" alt="Início com os módulos do app"><br><b>Início</b></td>
    <td align="center" width="25%"><img src=".github/assets/tela-tv.webp" width="200" alt="Controle remoto da TV"><br><b>TV</b></td>
    <td align="center" width="25%"><img src=".github/assets/tela-treino.webp" width="200" alt="Série em andamento, com carga e repetições"><br><b>Treino</b></td>
    <td align="center" width="25%"><img src=".github/assets/tela-progresso.webp" width="200" alt="Gráfico de progresso de um exercício"><br><b>Progresso</b></td>
  </tr>
</table>

<sub>Capturas do catálogo de telas (`npm run catalog`) de 15/12/2026, com dados de teste.</sub>

## O que ele faz

| Módulo | O que faz |
|---|---|
| **TV** | Controle remoto, atalhos e estado da TV |
| **Controle do PC** | Mouse, teclado, atalhos, mídia e energia de um PC pareado |
| **Treino** | Catálogo de exercícios, rotinas, sessões com séries e descanso, progresso e medidas |
| **Compras** | Lista compartilhada, categorias, sugestões, histórico e compras em grupo |
| **Vídeos** | Guarda no aparelho os links compartilhados pelo celular |
| **Conta e aparelhos** | Usuários, sessões, passkey de confirmação, agentes pareados e presença |

**Planejados** (aparecem no app como "Em Breve"): Saúde e Eventos, Monitor dos Serviços, Rede da Casa, Backup de Fotos e
Avisos.

A página [`/instalar`](https://uniover.onrender.com/instalar) mostra como instalar o app no Android, no iPhone, no
Windows e no Mac.

## Arquitetura

```mermaid
flowchart LR
    pwa["PWA<br/>Angular 22"] <-->|HTTPS| api["API<br/>.NET 10, monólito modular"]
    api --> db[("PostgreSQL<br/>um schema por módulo")]
    agent["Agente local<br/>Python 3.14"] -->|"WebSocket, só de saída"| api
    agent --> tv["TV"]
    agent --> pc["PC"]
```

- **Módulos com fronteira rígida:** um módulo só fala com outro pelos `*.Contracts` ou por eventos, e pode virar um
  deploy separado.
- **O agente disca para fora:** ele não precisa de porta aberta para a internet.
- **Contratos como fonte de verdade:** [`contracts/`](contracts/README.md) guarda o OpenAPI e os schemas usados entre as
  linguagens.
- **Funciona com rede ruim:** Workbox e fila offline no PWA, servido pela própria API.

Os motivos de cada escolha estão nas [decisões de arquitetura](adr/README.md).

| Pasta | Conteúdo |
|---|---|
| [`apps/api`](apps/api/README.md) | API .NET 10: solução, módulos e testes |
| [`apps/web`](apps/web/README.md) | PWA Angular 22 |
| [`apps/agent`](apps/agent/README.md) | Agente local em Python 3.14 |
| [`apps/mobile`](apps/mobile/README.md) | App Android (Capacitor) que abre o site |
| [`apps/tv-launcher`](apps/tv-launcher/README.md) | Tela inicial da TV (Android, Kotlin) |
| `apps/windows-installer` | Instalador do agente para Windows |
| [`contracts`](contracts/README.md) | Contratos entre linguagens (HTTP e agente) |

## Como rodar

Você precisa do .NET 10 SDK, do Node.js 24.15 ou mais novo e do [uv](https://docs.astral.sh/uv/). A partir da raiz:

```bash
# PWA em modo de desenvolvimento; espera a API em http://localhost:5080
npm --prefix apps/web ci
npm --prefix apps/web start

# API, em outro terminal
cd apps/api
PORT=5080 dotnet run --project src/UniOver.Host
```

A API precisa de um PostgreSQL e dos segredos abaixo. No PowerShell, defina a porta com `$env:PORT = "5080"`.

## Configuração

O ASP.NET Core lê estes valores do ambiente. Nenhum segredo fica no repositório.

| Variável | Para que serve |
|---|---|
| `ConnectionStrings__Default` | Conexão com o PostgreSQL |
| `Modules__Identity__Jwt__SigningKey` | Assinatura dos tokens de acesso |
| `Modules__Identity__TotpKey` | Chave de 32 bytes em base64 do autenticador; sem ela, esse cadastro fica indisponível |
| `Modules__Identity__RecoveryEmail__Enabled` | Liga a recuperação de conta por e-mail |
| `PORT` | Porta HTTP da API (a imagem Docker usa `10000`) |

Mais detalhes: [API](apps/api/README.md), [agente](apps/agent/README.md) e [canal de produção e deploy](docs/deploy.md).

## Testes

| Parte | Comando, a partir da raiz | Precisa de |
|---|---|---|
| API | `cd apps/api && dotnet test --solution UniOver.slnx` | Docker, para os testes de integração |
| PWA | `npm --prefix apps/web test` | `npm ci` feito |
| PWA, ponta a ponta | `npm --prefix apps/web run e2e` | Navegadores do Playwright |
| Agente | `uv --directory apps/agent run pytest` | uv |
| Tela inicial da TV | `cd apps/tv-launcher && ./gradlew testDebugUnitTest` | JDK 21 e Android SDK |

Para rodar uma suíte só no GitHub Actions: `gh workflow run suite.yml --ref <branch> -f suite=web-unit`.

## Segurança

Para relatar uma vulnerabilidade, siga a [política de segurança](SECURITY.md). Não abra issue pública.

## Licença

Proprietária, com código à vista e todos os direitos reservados: veja [LICENSE](LICENSE). O material em
[`assets-third-party/`](assets-third-party/README.md) segue as licenças de cada fonte.
