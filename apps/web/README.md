# UniOver Web (PWA)

Angular 22, standalone, zoneless, signals. Builder `@angular/build` (esbuild), testes com Vitest, e2e com Playwright.
Node `^24.15.0 || ^26`. TypeScript fixado em `~6.0`.

## Comandos

| Comando                 | O que faz                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm start`             | `ng serve` com proxy de `/api` e `/health` para `http://localhost:5080`                                           |
| `npm run build`         | build de produção em `dist/web/browser`, estilos adiados e service worker (o que a imagem Docker copia)           |
| `npm run watch`         | `ng build --watch` na configuração de desenvolvimento                                                             |
| `npm run build:icons`   | regera os PNGs dos ícones a partir dos SVGs de `design/icons` (os PNGs são versionados)                           |
| `npm run stamp:icons`   | grava o hash do conteúdo nas URLs dos ícones e em `public/app-identity.json` (`build:icons` já o faz)             |
| `npm run lint`          | variáveis CSS, ESLint (Angular, acessibilidade, i18n, fronteiras entre módulos) e tipos do service worker         |
| `npm test`              | testes unitários (Vitest, sem watch)                                                                              |
| `npm run test:ci`       | idem, com cada arquivo isolado, em dois grupos (`scripts/unit-pools.mjs`)                                         |
| `npm run test:coverage` | idem, com cobertura                                                                                               |
| `npm run e2e`           | Playwright (constrói o app e o serve): `iphone-12` (WebKit, 390x664) e `s23-fe` (Chromium, 411x800)               |
| `npm run catalog`       | catálogo de telas: visita todas as rotas no iPhone 12 e monta um HTML só (`npm run catalog:html` refaz só o HTML) |
| `npm run format:check`  | confere o Prettier                                                                                                |
| `npm run audit:pwa`     | Lighthouse sobre o build (precisa de Chrome; use `CHROME_PATH` se não achar)                                      |
| `npm run serve:dist`    | serve o build em `http://localhost:4300` como a API serve (CSP e nonce)                                           |

Primeira vez: `npm ci` e `npx playwright install chromium webkit`. Os prints do e2e ficam em `test-results/` (não versionados).

## Estrutura

```
src/app/
  core/        api, auth, sessão, configuração, conectividade, fila offline, pwa, módulos, SSE, tema e afins
  shared/      componentes visuais sem regra de negócio (`ui/`) e utilitários de entrada
  modules/
    home/      rota /        grade de módulos
    tv/        rota /tv
    training/  rota /treino
    shopping/  rota /compras
    videos/    rota /videos
    pc/        rota /pc
    settings/  rota /ajustes (rotas em `settings.routes.ts`)
    devices/   dispositivos e agente (usado pelos ajustes)
```

Cada módulo é uma rota preguiçosa declarada em `app.routes.ts` (`loadChildren`); as telas de entrada (`entrar`, `conectar`,
`convite`, `boas-vindas`) ficam fora da casca.

## Regra de fronteira

`modules/a` nunca importa de `modules/b`; só de `core/` e `shared/`. Imposto por `eslint-plugin-boundaries`
(`boundaries/dependencies` em `eslint.config.js`). Vale também para `import()` dinâmico.

## i18n

Idioma-fonte `pt-BR`. Texto em template leva o atributo `i18n` (id estável `@@modulo.chave`); texto em código usa
`` $localize`:@@id:Texto` ``. A regra `@angular-eslint/template/i18n` falha o lint para texto fixo.
O aviso "Locale data for 'pt-BR' cannot be found" do build é esperado: o Angular usa os dados da locale `pt`.

## Tema

Paleta p2 (verde-sálvia), claro e escuro, em `src/styles.css`. `ThemeService` segue `prefers-color-scheme` e grava
`data-theme` em `<html>`.

## Casca, service worker e auditoria

- **Build do service worker.** `npm run build` roda `ng build` e depois `scripts/build-sw.mjs`: empacota `src/sw.ts`
  com esbuild e injeta a lista de arquivos da casca (`workbox-build`, `injectManifest`) em `dist/web/browser/sw.js`.
  O `index.html` cru não entra no precache, porque tem marcadores que só o servidor troca; as páginas `/`, `/tv/`,
  `/treino/` e `/pc/` são buscadas do servidor na instalação, já com o manifest do módulo e o nonce da CSP. Um roteador de
  navegação por escopo mantém o manifest certo ao recarregar dentro de um módulo, online ou offline.
- **Abertura pela rede primeiro.** A navegação busca a página no servidor com prazo curto
  (`NAVIGATION_NETWORK_TIMEOUT_MS`, 1,5 s, em `core/pwa/sw-navigation.ts`); sem rede, passado o prazo, com erro 5xx,
  redirecionamento ou resposta que não é HTML, abre a página do precache do mesmo escopo. A resposta da rede nunca é gravada.
  Depois de um deploy a página nova abre sob o worker antigo (os arquivos com hash dela vêm da rede); quando o worker novo
  assume, a página pergunta se ele guarda os scripts dela (`core/pwa/sw-shell.ts`) e, se sim, não recarrega. O registro usa
  `updateViaCache: 'none'` e busca versão nova já na entrada.
- **API fora do cache.** `/api/**` usa `NetworkOnly`; escrita offline é da fila do app, não do worker.
- **Versão nova.** Por padrão a troca é automática e nunca mostra aviso nem pede toque, nem quando espera a pessoa ou
  quando falha (`SHOW_UPDATE_NOTICE` desligado): o worker novo
  troca (`SKIP_WAITING`) assim que chega, se a tela está limpa (`UnsavedWork`: editor sujo, escrita em voo, treino aberto,
  fila offline enviando, campo editado na tela; caixas de busca não contam) e nenhuma outra janela do app diz que está
  ocupada (`tab-busy.ts`; a janela congelada que não responde conta como livre). Senão a troca espera a próxima navegação
  concluída, a aba indo para segundo plano ou a abertura a frio. Uma navegação que a casca velha não pôde fazer abre
  sozinha quando o trabalho acaba. Com o aviso ligado (`uniover.update.tap-notice` no `localStorage`), vale a regra antiga:
  faixa "Nova versão disponível", troca automática só com uma janela aberta. Uma troca automática que
  não pega se repete calada e não vira laço (guarda de 2 min no `sessionStorage`). Cada abertura recarrega no máximo uma
  vez: outra recarga por versão nova espera a guarda da última (`LAST_RELOAD_KEY`), e a janela que já está na versão do
  worker que assumiu não recarrega. No app do celular, o aviso de app novo só aparece abaixo do `minimum` do
  `app-shell.json`. O worker só toma as páginas abertas (`clients.claim`) na
  primeira instalação ou depois desse pedido (`core/pwa/sw-claim.ts`), nunca por conta própria no meio de uma operação. A aba
  à vista busca versão nova a cada 15 min. O registro (`core/pwa/register-sw.ts`) só acontece em produção.
- **Arquivos com hash de versões anteriores.** Uma página aberta de antes do deploy ainda pede os pedaços da versão que
  carregou. A API responde 404 (nunca o `index.html`) a caminho com extensão que não existe e envia
  `Cache-Control: immutable` nos arquivos com hash (`PwaCachePolicy`); e a imagem retém os das últimas 3 versões no
  `wwwroot`. O workflow `web-assets.yml` (chamado pelo job `web-assets` do `deploy.yml` depois de cada publicação)
  anexa ao Release o artefato `web-assets-<versão>.tar.gz` (só `main`, `polyfills`, `styles` e `chunk` com hash, nunca
  `index.html` nem `sw.js`), e a etapa `retained` do `Dockerfile` baixa os anteriores com `scripts/retained-assets.mjs`
  (`RETAIN_RELEASES=0` desliga). Teste: `node --test scripts/retained-assets.test.mjs`.
  - **Rodar antes da primeira publicação com retenção.** A imagem só retém o que já está anexado a um Release, e o primeiro
    artefato só nasce depois da primeira publicação. Para a versão que está no ar não ficar sem arquivos retidos, rode
    manualmente o workflow `web-assets.yml` (`workflow_dispatch`) com a tag dela (ex.: `v0.54.0`) ANTES de publicar. Ele
    monta o PWA com o Dockerfile e o script do ramo sobre o código da tag, confere contra a página no ar e anexa ao Release.
  - **Melhor esforço, de propósito.** Se o GitHub estiver fora (ou com limite de requisições) durante o build da imagem, a
    publicação segue só com os arquivos da versão atual: não se trava a publicação por isso. A falha não passa em silêncio:
    o log do build mostra linhas `AVISO retenção:` e uma faixa final, e depois de publicar o `web-assets.yml` confere no ar
    (`check-live`: o `main` de cada versão anterior e uma amostra dos demais respondem 200) e emite `::warning::` do
    GitHub Actions se algum faltar.
- **Atualizar de verdade.** Ao tocar em "Atualizar", `PwaUpdateService` cobre a tela com um esqueleto (`update-skeleton.ts`),
  pede o `SKIP_WAITING`, **espera o `controllerchange`** (prazo de 8 s), apaga os caches de execução (todos menos o precache
  `workbox-precache*` e `exercise-art`) e só então recarrega, uma vez. Sem worker esperando, pede `registration.update()` e
  espera a instalação. Nunca desregistra o worker. Se um pedaço de código da casca antiga já não existe (deploy trocou os
  nomes), `chunk-error.ts` reconhece o erro (rota e `ErrorHandler`) e atualiza pelo mesmo caminho, uma vez por minuto no
  máximo (guarda no `sessionStorage`); depois de uma atualização, um vigia recarrega uma vez se o primeiro conteúdo não vier.
- **Teste da atualização.** `e2e/update/stale-shell.spec.ts` liga `e2e/server/two-versions-server.mjs`, que serve o build e,
  no meio do teste, uma cópia com outro hash em todos os arquivos (`next-version.mjs`), com worker lento e API lenta.
  Roda no `npm run e2e` e sozinho com `npx playwright test -c playwright.update.config.ts` (`UPDATE_E2E_DIST` aponta para
  outro build; com `UPDATE_E2E_LEGACY=1` não exige o esqueleto, para ver a falha num build anterior ao conserto).
- **Ensaio real da tela do PC.** `e2e/pc/pc-screen-real.spec.ts` usa o Chromium e o worker de tela do agente de verdade
  (`uniover_agent.adapters.pc_screen_worker`, a captura real do monitor principal e o WebRTC negociado entre os dois). Os
  demais testes do PC usam o dublê de `rtc-fake.ts`, que continua valendo para os cenários determinísticos. Aqui só o
  restante é de mentira: a API (rotas do Playwright), o canal de controle do PC (o dublê, só para a aba abrir a tela) e a
  bandeja, um processo pequeno que fala o protocolo real da bandeja (carimbo de vida, confirmação da visualização e pedido
  de parada). A bandeja e o worker rodam com `UNIOVER_HOME` dentro de `test-results/`, então a bandeja de verdade do PC
  nunca vê a visualização do ensaio. Cobre: o quadro real (uma janela inofensiva de cor lisa em tela cheia, que o teste
  reconhece no `canvas`), a confirmação da bandeja, a parada ao sair do módulo (a tela abre sozinha e não tem botão "Parar") e a parada pelo pedido da bandeja, com o
  worker saindo com código 0, sem erro na saída e a visualização sumindo da bandeja.

  **Atenção: nunca rode este ensaio numa máquina que alguém esteja usando** (nem por executor automático): ele abre uma
  janela em tela cheia, sempre no topo, que cobre o monitor principal. Só roda com `UNIOVER_E2E_REAL_SCREEN=1`, que nenhum
  script (`npm run e2e`, `npm test`) nem workflow define; com `CI` definida ele é pulado mesmo com a variável. A decisão
  fica em `e2e/pc/real-screen-gate.ts` e `e2e/pc/real-screen-gate.spec.ts` prova que, sem a variável, o ensaio é pulado.

  Pré-requisitos e como rodar (Windows, com o ambiente do agente pronto: `uv sync` em `apps/agent`):

  ```
  $env:UNIOVER_E2E_REAL_SCREEN = "1"
  npx playwright test e2e/pc/pc-screen-real.spec.ts --project=s23-fe
  ```

  Durante o ensaio uma janela verde em tela cheia fica no monitor principal por alguns segundos (Esc a fecha; ela também se
  fecha sozinha em 120 s), por isso ele é opt-in. O Windows precisa estar **desbloqueado** e com a sessão interativa
  aberta: bloqueado ou sem sessão, a captura não enxerga a janela e os testes são pulados, com o motivo. Também são pulados
  (sem falhar a suíte comum) fora do Windows, sem `UNIOVER_E2E_REAL_SCREEN=1`, no projeto WebKit (`iphone-12`, sem WebRTC)
  e sem o ambiente do agente; `UNIOVER_E2E_AGENT_PYTHON` aponta para outro Python do agente. O Chromium é aberto sem a
  ofuscação por nome mDNS dos candidatos (o agente só aceita endereços da rede local), então o PC precisa ter um endereço
  privado de rede local. Nenhum workflow de CI roda este ensaio.

- **Ensaio real do canal direto do PC.** `e2e/pc/pc-direct-real.spec.ts` liga o Chromium de verdade ao serviço do canal
  direto do agente de verdade (`PcDirectService`, o par `aiortc` e os handlers do PC, montados como no `Lab` de
  `apps/agent/tests/support_pc_direct.py`): negociação, SCTP, token e sinais de vida reais nos canais `pointer` e `input`. O
  PC do outro lado só anota o que receberia, então nada é digitado nem clicado na máquina, e nenhuma janela abre. O
  agente só coleta 127.0.0.1 e o Chromium (sem a ofuscação mDNS) oferece o endereço privado da rede local do PC: o
  tráfego não sai da máquina, mas o PC precisa ter esse endereço. Cobre: o canal abrir direto, um arrasto, um toque e
  um texto chegarem ao PC sem passar pela nuvem; sair da tela fechar o canal, o PC soltar tudo e o agente encerrar com
  código 0; e o token errado fazer o agente fechar o canal e o app seguir pela nuvem. Como lança processos do agente, é opt-in com a própria
  variável, que nenhum script nem workflow define (`real-screen-gate.ts`, provado em `real-screen-gate.spec.ts`):

  ```
  $env:UNIOVER_E2E_REAL_RTC = "1"
  npx playwright test e2e/pc/pc-direct-real.spec.ts --project=s23-fe --workers=2
  ```

  Precisa do ambiente do agente (`uv sync` em `apps/agent`, ou `UNIOVER_E2E_AGENT_PYTHON`), mas não de sessão interativa;
  sem a variável, no WebKit ou sem o ambiente do agente os testes são pulados.

- **Ensaio real da negociação da tela, sem janela.** `e2e/pc/pc-screen-rtc-real.spec.ts` liga o Chromium de verdade à
  sessão de tela do worker de verdade (`ScreenSession` com o par `aiortc`): negociação, SCTP, autenticação por token,
  protocolo de quadros e encerramento reais no canal `screen`. A captura é uma imagem lisa que passa pelo codificador
  JPEG real do worker e a bandeja fica de fora, então nenhuma janela abre e o desktop não é capturado (a captura e a
  bandeja reais ficam no ensaio de `pc-screen-real.spec.ts`). Cobre: um quadro chegar ao `canvas` com a cor da imagem,
  sair do módulo encerrar a sessão do worker com código 0, e o token errado fazer o worker fechar o canal sem enviar quadro.
  Usa a mesma variável do canal direto e as mesmas condições:

  ```
  $env:UNIOVER_E2E_REAL_RTC = "1"
  npx playwright test e2e/pc/pc-screen-rtc-real.spec.ts --project=s23-fe --workers=2
  ```

- **CSP.** `index.html` leva `ngCspNonce="__CSP_NONCE__"` e o marcador do manifest; o servidor troca os dois.
  O único estilo em linha é a base mínima do esqueleto de abertura, sempre com esse nonce, para pintar antes da folha
  externa; não há script em linha, e o critical CSS do Angular fica desligado (`inlineCritical: false`).
- **Servidor de teste.** `e2e/server/static-server.mjs` serve o `dist` com fallback para o `index.html`, troca o
  nonce e o manifest e envia a mesma CSP da API. Cópia manual: pode divergir da API, então o teste contra o contêiner
  real repete a checagem. O e2e falha com qualquer violação de CSP, online ou offline.
- **Auditoria.** `npm run audit:pwa` roda o Lighthouse (`lighthouserc.json`: acessibilidade >= 0,95, boas práticas
  > = 0,9, desempenho como aviso) e `scripts/audit-manifests.mjs`. A categoria "PWA" não existe mais no
  > Lighthouse 12+; a conferência de PWA fica por conta do e2e e do script de manifests.
- **Módulos.** `core/modules/` guarda o catálogo (`ModuleRegistry`) e as preferências da Início (`ModulePrefs`, só
  neste aparelho, em `localStorage`). Para um módulo novo com escopo próprio, acrescente o caminho em
  `core/modules/module-slugs.ts` (o service worker, o servidor de teste e o build leem a mesma lista).
- **Conexão.** `ConnectivityService` separa "sem rede" de "servidor acordando": a cortina só aparece com o navegador
  online e a requisição falhando; espera até 300 s consultando `/health/live` a cada 3 s.
