# 0038. Escopo `/` nos apps instalados dos módulos

- **Status:** Proposto
- **Data:** 14/12/2026

## Contexto

O ADR 0006 pede um manifest por módulo com `id` e `scope` estáveis. Os apps instalados da TV, do Treino e do PC
tinham `scope` `/tv/`, `/treino/` e `/pc/`. Dentro do app de um módulo, as telas fora desse caminho (Ajustes,
Início, entrada, Compras) e a recarga numa delas ficavam fora do escopo, e o Android e o iOS mostravam a barra do
navegador sobre o app. O dono pediu mais de uma vez que a barra nunca apareça no app instalado.

## Decisão

- Os três manifests usam `scope` `/`. O `id` de cada um não muda, então cada ícone continua sendo o mesmo app
  instalado (o navegador atualiza o escopo dele). O `start_url` continua apontando para a tela inicial do módulo.
- `scripts/manifest-ids.snapshot.json` registra o escopo novo. A trava de estabilidade continua: qualquer outra
  mudança de `id` ou `scope` ainda exige um ADR.
- Os manifests pedem `launch_handler` `focus-existing`: tocar no ícone com a janela já aberta foca a janela, e o app
  leva à tela inicial do módulo.
- Com `focus-existing` e escopo `/`, o navegador também entrega ao app aberto qualquer link do site que ele capture
  (no computador, com "abrir links compatíveis" ligado), sem navegar: o endereço chega só pelo `launchQueue`. O app
  trata como ícone apenas o `start_url` do próprio módulo, que segue a regra acima. Qualquer outro endereço do site
  (redefinição de senha, convite, uma tela de outro módulo) é aberto: na mesma janela com a tela limpa, ou numa janela
  nova se a tela guarda trabalho em curso. Isso vale mesmo com a volta à tela inicial desligada.
  O arquivo de instalação (`/conectar/*.exe` e `*.cmd`) não é uma tela: é baixado, e a janela fica onde está.
- O navegador pode recusar a janela nova, porque a entrega pelo `launchQueue` não é um toque na página. O link recusado
  fica guardado na memória (nunca gravado: pode levar o segredo de uma redefinição de senha) e o próximo toque da pessoa
  tenta abrir a janela de novo. Recusada outra vez, ele abre na mesma janela se o trabalho já acabou, ou segue guardado.
  Enquanto houver um link guardado, a recarga automática espera, para ele não se perder.

## Consequências

- O app de um módulo nunca mostra a barra do navegador, em nenhuma tela nem depois de uma recarga.
- No Android, quatro apps instalados cobrem a origem inteira. Desde o Android 12, um link do UniOver vindo de outro
  app abre no navegador padrão (o domínio não é verificado), então não aparece escolha entre os apps.
- No computador, com mais de um app instalado aberto, um link capturado abre no app que o navegador escolher. O
  endereço é aberto, mas a janela pode ser a de outro módulo.
- O Android aplica o escopo novo quando o Chrome atualiza o app instalado (na abertura, em até um dia). O iOS só o
  lê ao instalar, então lá é preciso adicionar o ícone de novo.

## Alternativas consideradas

- **Manter o escopo por módulo e abrir as telas comuns em outra janela:** a pessoa sairia do app instalado a cada
  ida aos Ajustes ou à entrada.
- **Copiar as telas comuns para dentro de cada caminho de módulo:** duplica rotas e endereços sem ganho para a pessoa.
