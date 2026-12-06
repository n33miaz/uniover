# 0030. Reinstalação do agente no mesmo PC assume as TVs do antigo

- **Status:** Aceito (fatia da API implementada na `develop`, com a fatia do agente e da web ainda pendente)
- **Data:** 05/12/2026

## Contexto

Quem reinstala o agente num PC pareia um agente novo, e a TV continua ligada ao antigo, que nunca mais conecta. Hoje é
preciso trocar o computador da TV à mão. O pedido de pareamento é anônimo, então nada que o agente diga sobre si pode,
sozinho, dar poder sobre o que já existe na conta.

## Decisão

- O agente manda no `POST /api/v1/devices/pairing/start` o campo opcional `machineHash`: 64 caracteres hexadecimais
  minúsculos. Ele só o manda à API que lista `pairing.machine_hash` em `features`. O valor deve ser um SHA-256 com sal
  próprio do UniOver sobre a identidade da máquina e do usuário do Windows (a instalação é por usuário, [ADR 0017](0017-instalacao-por-usuario-no-windows.md)).
  O identificador cru da máquina nunca sai do PC. A API guarda o hash no pedido e no agente e nunca o devolve em listagem.
- A substituição só acontece na aprovação do pareamento, feita pelo dono da conta (rota do administrador com passkey ou
  rota do convidado com a senha). Os candidatos são os agentes não revogados que a mesma conta pareou, da mesma
  plataforma e **desligados** (sem sessão há pelo menos a graça de reconexão, 25 s; logo depois de a API subir, ninguém
  conta como desligado). Casam pelo mesmo hash ou, se o antigo não tem hash (agente anterior), pelo mesmo nome sem
  diferença de maiúsculas. Um hash diferente nunca cai para o nome. Pedido sem hash nunca substitui. Com zero ou mais de
  um candidato, o pareamento segue normal.
- Na mesma transação da aprovação: o antigo é revogado (motivo `replaced`), a trilha `pairing_audit` grava
  `agent_revoked` com o id do pareamento que causou a troca, e saem pela outbox `devices.agent-revoked.v1` e
  `devices.agent-replaced.v1` (`AgentReplaced`, em `Devices.Contracts`). A TV nova não é criada.
- O módulo Tv assina `AgentReplaced` e passa cada TV do slug antigo para o novo pela mesma troca de computador da tela de
  TVs. O Devices não conhece o módulo Tv nem o banco dele. O convidado que substitui o próprio PC não esbarra no teto de
  computadores, porque o antigo sai junto.

## Modelo de ameaças

| Ameaça | Mitigação |
|---|---|
| Alguém forja o hash de outro PC | O hash não é credencial: só vale na aprovação do dono, e só entre agentes da conta dele. |
| Golpe para o dono aprovar um código falso que leva a TV de um PC ativo | Agente conectado nunca é substituído, por hash ou por nome; a resposta traz `replacedAgentId`. |
| Agente de outra conta | Fora dos candidatos (`paired_by` igual a quem aprova). |
| Dois usuários do Windows no mesmo PC | O hash inclui o usuário; e, se dois agentes casam, nada é trocado. |
| Rastreio do PC pelo hash | Valor com sal próprio, sem o identificador cru; não sai em listagem nem em evento. |
| Troca sem rastro | Revogação e aprovação ligadas pelo mesmo `pairingId`, com conta, IP e aparelho. |

## Consequências

- Reinstalar no mesmo PC mantém a TV, as filiações e os atalhos dela, sem passo manual.
- A presença é em memória e por instância. A graça de reconexão cobre a volta normal depois de um reinício; um agente que
  segue ligado à instância antiga por mais tempo que ela, durante a troca na publicação, apareceria desligado na nova. O
  caso exige aprovação do dono nesse intervalo e fica registrado.
- Se o agente antigo não tinha TV, o novo também fica sem TV, como antes.
- A coluna `machine_hash` entra anulável, sem padrão e sem índice (só metadado no Postgres). A API anterior ignora o
  campo, e o agente anterior não o manda.

## Alternativas consideradas

- **Porta síncrona no `Tv.Contracts`, na transação da aprovação:** atômica, mas repetiria no Devices efeitos do módulo Tv
  (canal direto, ligação em memória, limpeza). O evento usa o caminho que o próprio módulo Tv já mantém.
- **Substituir só pelo nome:** nomes se repetem entre PCs, e o dono pode renomear; o nome fica só para o agente sem hash.
- **Exigir a escolha explícita do agente antigo na tela:** mais seguro contra engano, mas não funciona sem mudar o app.
  Fica para a fatia do app, que mostra a troca antes de aprovar.
