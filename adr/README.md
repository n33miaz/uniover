# Decisões de arquitetura (ADRs)

Um ADR (*Architecture Decision Record*) é um texto curto que registra **uma** decisão de arquitetura, o
motivo dela e o que se ganha e se perde com ela. Serve para que, meses depois, qualquer pessoa entenda por
que o código é como é, sem precisar adivinhar.

## Como propor um ADR

1. Copie `0000-template.md` para `NNNN-titulo-curto.md`, com o próximo número livre.
2. Preencha Contexto, Decisão, Consequências e Alternativas consideradas. Seja breve: 20 a 50 linhas.
3. Marque o Status como `Proposto` e abra o PR junto com (ou antes de) o código que depende da decisão.
4. Com a aprovação do dono, o Status passa a `Aceito`.
5. ADR aceito não se reescreve. Para mudar uma decisão, crie um ADR novo e marque o antigo como
   `Substituído por NNNN`.

## Índice

| # | Decisão | Status |
|---|---|---|
| [0001](0001-registrar-decisoes-em-adrs.md) | Registrar decisões de arquitetura em ADRs | Aceito |
| [0002](0002-monolito-modular.md) | Monólito modular com módulos extraíveis | Aceito |
| [0003](0003-fatias-verticais-e-portas.md) | Fatias verticais com portas e adaptadores dentro de cada módulo | Aceito |
| [0004](0004-monorepo-e-contracts.md) | Monorepo com `contracts/` como fonte de verdade entre linguagens | Aceito |
| [0005](0005-api-dotnet-e-agente-python.md) | API em .NET 10 e agente em Python | Aceito |
| [0006](0006-pwa-angular.md) | PWA em Angular 22 com Workbox, servido pela própria API | Aceito (escopo dos apps dos módulos atualizado em 0038) |
| [0007](0007-agente-por-websocket.md) | Agente local que disca para fora por WebSocket; MQTT como adaptador futuro | Aceito |
| [0008](0008-contrato-do-agente.md) | Contrato do agente: envelope versionado, JSON Schema e AsyncAPI | Aceito |
| [0009](0009-postgres-schema-por-modulo.md) | Postgres (Neon) com um schema e um DbContext por módulo, sem chave estrangeira entre módulos | Aceito |
| [0010](0010-eventos-com-outbox.md) | Eventos de integração por porta própria com outbox em Postgres; broker depois | Aceito |
| [0011](0011-autenticacao.md) | Autenticação: senha, JWT curto, refresh rotativo em cookie, passkey para ação perigosa, token de dispositivo | Aceito (exceção em 0015) |
| [0012](0012-material-de-terceiros.md) | Material de terceiros com licença própria em `assets-third-party/` | Aceito |
| [0013](0013-fluxo-de-git.md) | Fluxo de git: `develop` e `main` protegidas, Conventional Commits | Substituído por 0019 |
| [0014](0014-csp-com-nonce.md) | CSP estrita com nonce por requisição, gerado pela API e injetado no `index.html` | Aceito |
| [0015](0015-recuperacao-do-refresh.md) | Recuperação do refresh cuja resposta se perdeu, com prova da chave do aparelho | Aceito (exceção à detecção de reuso de 0011); cadeia substituída por 0037; token sem prova alterado por 0053 |
| [0016](0016-atualizacao-do-agente.md) | Atualização do agente: canal configurável, pacote conferido, prova antes de confiar | Aceito (pontos esclarecidos em 0026) |
| [0017](0017-instalacao-por-usuario-no-windows.md) | Instalação por usuário e pastas do agente no Windows | Aceito |
| [0018](0018-manifesto-assinado-do-agente.md) | Manifesto assinado para atualização do agente | Aceito |
| [0019](0019-production-flow.md) | Fluxo de produção pela `develop` | Aceito (Nightly esclarecida em 0029; deploy contínuo opcional em 0035) |
| [0020](0020-armazenamento-local-da-caixa-de-videos.md) | Armazenamento local da caixa de vídeos | Aceito |
| [0021](0021-controle-e-tela-do-pc-em-devices.md) | Controle e tela do PC como fatia de Devices | Aceito (ponto esclarecido em 0026; registro de uso da TV atualizado em 0029; PC de outra conta tratado em 0050) |
| [0022](0022-assinatura-e-publicacao-do-release.md) | Assinatura do manifesto antes da publicação do Release | Aceito |
| [0023](0023-faixa-vpn-no-canal-direto-do-pc.md) | Faixa de VPN (CGNAT) opcional no canal direto do PC | Aceito (seleção dos candidatos locais atualizada em 0028; faixa recusada tratada pelo 0033) |
| [0024](0024-modulo-shopping.md) | Módulo Shopping: grupo da casa, lista local-first e leitura opcional do Economize | Aceito |
| [0025](0025-acesso-antes-do-logon.md) | Acesso ao PC antes do logon e desbloqueio de longe | Aceito (fatia 1 implementada na `develop`, com o desbloqueio de longe ainda pendente) |
| [0026](0026-esclarecimentos-dos-adrs-0016-e-0021.md) | Esclarecimentos dos ADRs 0016 e 0021: rollback, árvore do GitHub e rota legada do PC | Aceito |
| [0027](0027-volta-depois-de-queda-de-energia.md) | Volta do PC depois de uma queda de energia | Proposto |
| [0028](0028-candidatos-lan-e-vpn-na-resposta-do-pc.md) | Candidatos de LAN e VPN na resposta SDP do PC | Aceito |
| [0029](0029-uso-do-canal-da-tv-por-evento-e-nightly-antes-da-versao.md) | Uso do canal da TV por evento e Nightly antes da versão | Aceito |
| [0030](0030-reinstalacao-do-agente-no-mesmo-pc.md) | Reinstalação do agente no mesmo PC assume as TVs do antigo | Aceito (fatia da API implementada na `develop`, com a fatia do agente e da web ainda pendente) |
| [0032](0032-internet-da-tv-pelo-hotspot-do-pc.md) | Internet da TV pelo hotspot móvel do PC | Proposto |
| [0033](0033-faixa-de-vpn-invalida-impede-o-agente-de-iniciar.md) | Faixa de VPN inválida impede o agente de iniciar | Aceito |
| [0034](0034-ver-o-pc-fora-de-casa-pelo-tailscale.md) | Ver o PC fora de casa pelo Tailscale | Substituído por 0060 |
| [0035](0035-deploy-continuo-opcional.md) | Deploy contínuo opcional pela `develop` | Proposto |
| [0036](0036-controle-e-tela-no-desktop-seguro.md) | Controle e tela do PC no desktop seguro (tela de bloqueio, UAC e Ctrl+Alt+Del) | Proposto |
| [0037](0037-cadeia-curta-na-recuperacao-do-refresh.md) | Cadeia curta de recuperações do refresh | Aceito |
| [0038](0038-escopo-raiz-nos-apps-dos-modulos.md) | Escopo `/` nos apps instalados dos módulos | Aceito |
| [0039](0039-instalador-guiado-do-windows.md) | Instalador guiado do Windows num único arquivo | Aceito |
| [0040](0040-trabalhador-de-midia-no-pc.md) | Trabalhador de mídia no PC do dono | Aceito (núcleo e armazenamento implementados na `develop`; ligação da fila ao agente, download e transcrição ainda pendentes) |
| [0041](0041-confirmacao-para-agir-na-tela-de-bloqueio.md) | Confirmação por passkey para agir na tela de bloqueio | Proposto |
| [0042](0042-origem-da-trava-e-passkey-das-contas-convidadas.md) | Origem dos valores da trava de tela e passkey das contas convidadas | Proposto |
| [0043](0043-de-quem-e-a-tv.md) | De quem é a TV | Proposto |
| [0044](0044-estado-stopped-no-pc-screen-state-v1.md) | Estado `stopped` no `pc.screen.state.v1` sem nova versão | Aceito |
| [0045](0045-fronteira-da-aprovacao-no-pc.md) | O que a aprovação de aparelho no PC protege | Aceito |
| [0046](0046-acesso-antes-do-primeiro-logon.md) | Acesso ao PC antes do primeiro logon | Aceito (opção B, desligada por padrão; em implementação, falta conferir num PC real) |
| [0047](0047-tv-pelo-proprio-celular.md) | O app controla a TV pelo próprio celular | Aceito (desligamento agendado tratado em 0048) |
| [0048](0048-desligamento-agendado-pelo-celular.md) | O celular pode guardar o desligamento agendado da TV | Aceito |
| [0049](0049-entradas-da-samsung-por-nome.md) | Entradas da TV Samsung por nome: canal local da TV primeiro, SmartThings adiado | Aceito |
| [0050](0050-compartilhar-o-pc-por-link.md) | Compartilhar o PC por link | Proposto |
| [0051](0051-administracao-de-pessoas-e-tempo-de-uso.md) | Administração de pessoas e tempo de uso | Proposto (alcance da cabeça da família tratado em 0064) |
| [0052](0052-instalacao-antiga-e-substituida.md) | Uma instalação com o nome antigo é substituída antes do uso: revisão no `start_url` e build do app | Aceito |
| [0053](0053-prova-antes-de-encerrar-a-sessao.md) | Pedir a prova do aparelho antes de encerrar a sessão | Aceito |
| [0054](0054-prova-do-aparelho-sem-o-cookie.md) | O aparelho mantém a sessão pela chave, sem depender do cookie | Aceito |
| [0055](0055-icone-novo-no-iphone-pela-entrada-por-qr.md) | No iPhone, o ícone novo entra na conta por um código que o app antigo confirma | Aceito |
| [0056](0056-como-saber-que-a-tv-esta-desligada.md) | Como saber que a TV está desligada | Proposto |
| [0057](0057-ar-condicionado-pela-nuvem-oficial.md) | Ar-condicionado pela nuvem oficial do fabricante | Proposto |
| [0058](0058-familia-e-convidados.md) | Família e convidados: um acesso só, com fim, no lugar dos links de cada módulo | Proposto (uso de um membro tratado em 0064) |
| [0059](0059-aspirador-pelo-agente.md) | Aspirador pelo agente, com a chave selada até o PC | Proposto |
| [0060](0060-pc-access-from-any-network.md) | Reach the PC from any network | Proposed (API implemented, off by default; agent and client pending) |
| [0061](0061-tv-do-celular-tambem-por-um-pc.md) | A TV pareada pelo celular também funciona por um PC ligado | Proposto (decisão 1 substituída por 0062) |
| [0062](0062-tv-permission-from-the-phone.md) | The PC uses the TV permission given to the phone | Proposed |
| [0063](0063-files-one-acceptance-at-installation.md) | The files of the PC are accepted once, at installation | Proposed |
| [0064](0064-uso-de-um-membro-para-a-cabeca-da-familia.md) | O uso de um membro, para quem é a cabeça da família | Aceito (a leitura está na API; limites e minutos extras, ainda não) |
| [0065](0065-how-a-tv-permission-is-lost.md) | How a TV permission is lost, and a sealed copy for a new phone | Proposed |
