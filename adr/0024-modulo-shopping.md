# 0024. Módulo Shopping: grupo da casa, lista local-first e leitura opcional do Economize

- **Status:** Aceito
- **Data:** 03/12/2026

## Contexto

O módulo Compras (`Shopping`, rota `/api/v1/shopping`) entrou em 11/11/2026 sem ADR. Ele atende uma casa:
produtos, lista permanente, idas ao mercado e as pessoas que compartilham tudo isso. As forças em jogo:

- a lista é usada no mercado, onde a rede falha, e duas pessoas editam ao mesmo tempo;
- o módulo precisa seguir o [ADR 0002](0002-monolito-modular.md) e o [ADR 0009](0009-postgres-schema-por-modulo.md):
  schema e `DbContext` próprios, contas só como UUID, sem chave estrangeira para outro módulo;
- o dono tem outro sistema, o Economize, que sabe quanto está livre até o salário e guarda compras feitas; o
  Compras pode se beneficiar disso, mas não pode depender dele nem expor a chave de integração.

## Decisão

- **Fatia vertical própria**, com schema `shopping` e `ShoppingDbContext`. Toda rota exige a permissão
  `module:shopping`, e o grupo de quem chama delimita o que a rota alcança.
- **O grupo é a unidade de posse.** Produto, item da lista e compra pertencem a um grupo; uma pessoa tem no
  máximo uma participação ativa, e sair deixa lápide. Entrar por convite (link ou QR) é de uso único, vale 7
  dias, é revogável, no máximo 10 pendentes por grupo; o banco guarda só o SHA-256 do segredo. Quem já tem
  lista própria com itens ou outras pessoas é recusado, para ninguém perder a lista sem saber. Entrada e
  saída são fonte da trilha de auditoria do administrador.
- **Escrita local-first e idempotente.** O app grava num IndexedDB por conta (`uniover-shopping-<id>`) com
  fila de operações, retrato do que o servidor confirmou e cursor do feed. O servidor aplica cada operação
  com chave de idempotência e trava a linha do grupo (várias na ordem do UUID, para pedidos cruzados não se
  esperarem). Registros duplicados são juntados, e o id antigo fica em `ShoppingMergedId` para apontar ao
  vigente.
- **Categorias em `contracts/shopping/categories.json`**, lidas pela API (recurso embutido) e pelo app (cópia
  conferida por teste), no espírito do [ADR 0004](0004-monorepo-e-contracts.md).
- **Economize é opcional e só de leitura.** Desligado por padrão (`Modules:Shopping:Economize`); ligado exige
  endereço https sem usuário nem consulta e chave `eco_...`, validados na partida. A chave nunca é devolvida,
  registrada em log nem posta em erro; redirecionamentos não são seguidos; o ritmo é limitado (60 pedidos/min
  por processo). Nada roda sozinho: o conselho (melhor dia, quanto está livre) e a importação das compras só
  nascem de um pedido de quem usa o app.
- **Sem trabalho de fundo próprio**, para o banco poder dormir; a limpeza da trilha e dos convites entra na
  rodada diária que os outros módulos já têm.

## Consequências

- A lista funciona sem rede e converge quando a conexão volta; em troca, o app carrega fila e regras de
  mesclagem, e mudar o esquema local exige um bloco `version(n)` novo.
- O limite de 60 pedidos/min do Economize é por processo e só vale porque a API roda numa instância; com mais
  instâncias, o limite precisa ir para um lugar compartilhado.
- Se o Economize sair do ar ou recusar a chave, o Compras segue; só o conselho e a importação ficam
  indisponíveis, com o motivo.
- Contas entram no módulo só como UUID, sem consulta ao banco de outro módulo.

## Alternativas consideradas

- **Lista por pessoa, sem grupo:** obriga a copiar a lista da casa entre aparelhos e contas.
- **Servidor como única fonte, sem fila local:** a lista não abriria nem aceitaria marcação no mercado sem
  rede.
- **Sincronizar com o Economize em segundo plano:** exigiria serviço de fundo, mantendo o banco acordado, e
  acoplaria a disponibilidade do Compras à do Economize.
- **Fundir o Compras ao Economize:** dois produtos com ciclos de vida e dados diferentes; a leitura por chave
  de integração basta.
