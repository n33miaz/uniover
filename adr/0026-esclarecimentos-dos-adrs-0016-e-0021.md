# 0026. Esclarecimentos dos ADRs 0016 e 0021: rollback, árvore do GitHub e rota legada do PC

- **Status:** Aceito
- **Data:** 04/12/2026

## Contexto

Três pontos dos ADRs aceitos ficaram ambíguos ou desatualizados depois que o manifesto assinado do
[ADR 0018](0018-manifesto-assinado-do-agente.md) entrou em uso e que a rota do canal WebRTC do PC foi
separada em arquivos próprios:

- O [ADR 0016](0016-atualizacao-do-agente.md) diz que não há trava contra voltar a um commit mais antigo.
  Com a assinatura ativa, isso deixa de ser verdade: o ADR 0018 recusa manifesto de outro commit com
  `sequence` menor ou igual.
- O ADR 0016 diz que a árvore indisponível não trava a atualização. O ADR 0018 define que isso só vale com
  manifesto assinado válido; sem assinatura ativa, a árvore é obrigatória.
- O [ADR 0021](0021-controle-e-tela-do-pc-em-devices.md) menciona o prefixo legado `/api/v1/pc/rtc`, mas
  não diz que ele foge da convenção de prefixo por módulo do [ADR 0002](0002-monolito-modular.md).

ADR aceito não se reescreve; este registro substitui apenas os pontos abaixo.

## Decisão

- **Rollback (substitui o ponto correspondente do ADR 0016).** Sem assinatura ativa (lista de chaves
  embutidas vazia), continua sem trava contra voltar a um commit mais antigo, para que a troca de `develop`
  para `main` seja possível mesmo com a `main` atrás. Com assinatura ativa, vale o anti-rebaixamento do ADR
  0018: manifesto de outro commit com `sequence` menor ou igual ao maior já aceito é rejeitado, e um rollback
  legítimo exige republicar o Release com sequência nova. O mesmo commit com o mesmo número segue aceito, por
  ser nova tentativa de uma atualização que falhou.
- **Conferência da árvore do GitHub (substitui o ponto correspondente do ADR 0016).** Divergência entre um
  arquivo de `apps/agent` e a árvore do commit sempre recusa o pacote. Sem assinatura ativa, a árvore é
  obrigatória: indisponível (rede, limite de consultas) também recusa a atualização. Com manifesto assinado
  válido, a árvore vira conferência extra: a falha da consulta não trava a atualização e fica registrada como
  aviso.
- **Rota legada do PC (exceção ao ADR 0002).** O controle e a tela do PC seguem como fatia de `Devices`, mas o
  canal WebRTC mantém a rota `/api/v1/pc/rtc`, registrada fora do grupo `/api/v1/devices`. É uma exceção
  explícita à convenção de prefixo por módulo do ADR 0002, mantida para não quebrar os clientes existentes.
  Rota nova da fatia usa o prefixo do módulo.

## Consequências

- Quem lê o ADR 0016 deve consultar este registro nesses dois pontos; o restante do ADR 0016 e do ADR 0021
  continua valendo.
- Um rollback do agente com a assinatura ativa passa a ter custo conhecido: nova publicação, nova sequência.
- A rota legada é uma dívida conhecida. Remover o prefixo `/api/v1/pc/rtc` exige período de compatibilidade
  com os clientes antigos e um ADR próprio.

## Alternativas consideradas

- **Editar os ADRs 0016 e 0021 no lugar:** apaga o texto que foi aceito e o motivo da mudança; contraria a
  regra de que ADR aceito não se reescreve.
- **Mover a rota para `/api/v1/devices`:** quebraria os clientes que ainda usam o prefixo antigo; fica para
  decisão própria.
