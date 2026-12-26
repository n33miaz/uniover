# 0052. Uma instalação com o nome antigo é substituída antes do uso

- **Status:** Aceito
- **Data:** 25/12/2026

## Contexto

O nome dos apps instalados passa a ser `UniOver`. O nome e o ícone de um app web instalado são os do dia da instalação: o
iPhone nunca os troca, e o Chrome, desde a versão 144, só os troca depois de um toque num item do menu. O app Android os
troca sozinho ao ser atualizado. É preciso saber, com certeza, que uma instalação é antiga antes de pedir a troca.

## Decisão

- **Prova no app web.** O `start_url` dos quatro manifests leva `uniover_rev=2` (`APP_REVISION`). O ícone abre o `start_url`
  gravado, então um ícone que abre com `uniover_app` e sem revisão, ou com uma menor, é de uma instalação antiga. `id` e
  `scope` não mudam. `manifest-ids.snapshot.json` passa a guardar também os nomes e o `start_url`.
- **A prova dura até a troca.** O Chrome muda o `start_url` gravado sem perguntar, então uma abertura com a revisão atual
  não desfaz a prova. Ela fica no `localStorage`, uma chave por app (`uniover.app-revision.outdated.<app>`), e só sai com um
  sinal do navegador, recebido pelo `InstallPromptCapture`:
  - `appinstalled`, em qualquer janela: o app foi instalado de novo. O aparelho passa a contar como atual, e nem o ícone
    antigo, se ainda existir, traz a tela de volta;
  - `beforeinstallprompt`, só numa aba comum: o app não está instalado. A prova sai, e uma nova abertura antiga a refaz.
- **De qual app é o sinal.** Do manifest da página. Se a aba mudou de módulo sem recarregar, não se sabe qual dos dois: o
  `beforeinstallprompt` é ignorado e o `appinstalled` libera ambos.
- **Só no Chrome** (marca `Google Chrome` e os dois eventos presentes). Nos outros navegadores a prova acaba com a janela.
- **Prova no app Android.** O `build` de `UniOverTv.info()`: até `LAST_OLD_NAME_BUILD`, ou sem dizer o build, é antigo. O app
  tem 8 segundos para responder, como o site; sem resposta a tela não aparece e os outros avisos seguem.
- **Uma tela só** (`OutdatedInstallScreen`) cobre tudo, antes da entrada e em todos os módulos. No app web pede a remoção e
  leva à instalação. No app Android só atualiza por cima: nunca pede a remoção, que apagaria a conta e as TVs pareadas.
- **Sem prova, nada aparece:** aba do navegador, sem rede, endereço sem a marca do ícone, resposta que não chega. A tela
  também espera o site servir as duas versões novas: `build` de `instalar/app.json` acima do último antigo e o manifest com o
  nome e a revisão atuais.
- **Chave:** `outdatedLock` em `app-shell.json`, lido da rede a cada decisão. Sem o campo vale ligado; `false` desliga.
- Com a tela no ar, nenhum outro aviso de atualização aparece.

## Consequências

- A tela só começa a aparecer quando um APK com o nome novo for publicado em `instalar/app.json`.
- Uma instalação que nunca abriu pelo endereço antigo com este código não deixou prova. Se o Chrome trocar o `start_url`
  antes, ela conta como atual e vale o cartão do `AppIdentityNotice`, que ensina o toque. Preferimos deixar passar uma
  instalação antiga a prender uma nova.
- No iPhone nada fica no `localStorage`: não há os dois eventos, e o ícone abre sempre o endereço do dia em que foi criado,
  então cada abertura do ícone antigo refaz a prova. Uma instalação nova abre com a revisão atual e começa sem prova. O app
  da tela de início tem armazenamento separado do Safari; que ele some com o ícone é o esperado, mas não achamos documento da
  Apple que o diga, e a decisão não depende disso.
- Resta um caso em que a prova sobra: a troca feita sem que uma página deste código receba nenhum dos dois eventos (uma aba
  ainda com a versão anterior do site, ou um app trazido pela sincronização do Chrome no computador). Apagar os
  dados do site ou desligar a chave resolve.
- Uma instalação de antes da marca `uniover_app` não se distingue de um link aberto no app, e fica de fora.
- Remover o app no iPhone apaga o que ele guarda: a pessoa entra de novo, e o que não foi enviado se perde.
- Trocar o nome ou o ícone outra vez não sobe a revisão por si: só quando valer substituir todas as instalações.

## Alternativas consideradas

- **Comparar com a identidade já vista (`app-identity`):** diz que algo mudou desde a última abertura, não o que está
  instalado; uma reinstalação pareceria antiga.
- **Usar a identidade gravada pela versão anterior (`APP_IDENTITY_SEEN_PREFIX`) como prova na primeira abertura:** o registro
  fica no aparelho depois da remoção. Quem removeu e instalou de novo por uma aba ainda com a versão anterior, que não ouve
  os sinais para este fim, tem o registro antigo e o `start_url` novo, igual a uma instalação antiga que o Chrome atualizou.
  Prenderia uma instalação nova, então ficou de fora.
- **Aceitar os sinais de todo navegador com base no Chromium:** o suporte aos dois eventos no Samsung Internet e no Opera não
  está claro nas fontes, e um sinal que falta prenderia a instalação nova.
- **Ler o manifest em uso:** o navegador não conta à página qual nome gravou.
- **Subir o `minimum` do `app-shell.json`:** só vale para o app Android e só mostra uma faixa.

## Fontes

Consultadas pelos trechos que a busca devolve, não pela página inteira; nada foi conferido num aparelho.

- `appinstalled` dispara em toda instalação, por qualquer caminho, também pelo menu do navegador:
  web.dev/articles/customize-install.
- `beforeinstallprompt` não dispara com o app já instalado, no computador e no Android com WebAPK:
  web.dev/learn/pwa/installation-prompt. Volta a disparar depois da remoção: developer.chrome.com/blog/a2hs-updates. Um atalho
  antigo do Android que não é WebAPK pode recebê-lo ainda instalado: a prova sai e a próxima abertura dele a refaz.
- No Android com WebAPK, `appinstalled` vem quando a pessoa aceita, antes de o app ficar pronto:
  web.dev/learn/pwa/detection.
- O Chrome 144 aplica sozinho os campos do manifest, menos o nome e os ícones:
  developer.chrome.com/blog/improvements-to-web-app-updates.

## Atualização (26/12/2026)

No iPhone e no iPad a tela não aparece: a instalação antiga continua em uso, com o nome e o ícone do dia em que foi criada.
O app da tela de início tem cookies e armazenamento só dele, então removê-lo leva a entrada na conta junto, e só sair ou uma
revogação pode encerrar uma sessão.

- **Chave:** `outdatedLockIos` em `app-shell.json`. Só `true` liga a tela nesses aparelhos; sem o campo, ou com `false`, fica
  desligada. `outdatedLock` continua valendo para todos: desligada, nenhuma tela aparece.
- O cartão do `AppIdentityNotice` também não aparece ali, com a chave ligada ou não: ele pedia a mesma remoção.
- Android, computador e app Android seguem como antes.
