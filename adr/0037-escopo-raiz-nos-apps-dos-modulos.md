# 0037. Escopo `/` nos apps instalados dos módulos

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

## Consequências

- O app de um módulo nunca mostra a barra do navegador, em nenhuma tela nem depois de uma recarga.
- No Android, quatro apps instalados cobrem a origem inteira. Desde o Android 12, um link do UniOver vindo de outro
  app abre no navegador padrão (o domínio não é verificado), então não aparece escolha entre os apps.
- O Android aplica o escopo novo quando o Chrome atualiza o app instalado (na abertura, em até um dia). O iOS só o
  lê ao instalar, então lá é preciso adicionar o ícone de novo.

## Alternativas consideradas

- **Manter o escopo por módulo e abrir as telas comuns em outra janela:** a pessoa sairia do app instalado a cada
  ida aos Ajustes ou à entrada.
- **Copiar as telas comuns para dentro de cada caminho de módulo:** duplica rotas e endereços sem ganho para a pessoa.
