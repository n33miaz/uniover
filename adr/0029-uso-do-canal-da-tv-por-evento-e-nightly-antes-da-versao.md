# 0029. Uso do canal da TV por evento e Nightly antes da versão

- **Status:** Aceito
- **Data:** 05/12/2026

## Contexto

Dois ADRs aceitos descrevem um comportamento que mudou ou que ficou implícito:

- O [ADR 0021](0021-controle-e-tela-do-pc-em-devices.md) diz que `Devices` chama
  `ITvDirectChannels.RecordUseAsync` diretamente, com fila em memória e registro de melhor esforço. Essa
  chamada foi removida: a porta `ITvDirectChannels` só resolve o alvo, e o uso chega à trilha da TV por
  evento de integração, como o [ADR 0002](0002-monolito-modular.md) e o
  [ADR 0010](0010-eventos-com-outbox.md) pedem.
- O [ADR 0019](0019-production-flow.md) manda confirmar uma execução bem-sucedida da Nightly no commit da
  ponta da `develop` antes do PR de versão, mas não diz se isso é obrigatório nem se algum workflow
  confere.

ADR aceito não se reescreve; este registro substitui apenas os pontos abaixo.

## Decisão

- **Registro de uso do canal da TV (substitui o parágrafo da chamada direta do ADR 0021).** A abertura do
  canal com escopo `tv` e, quando disponíveis, as contagens de uso no fechamento chegam à trilha da TV pelo
  evento `devices.tv-direct-used.v1`. `Devices` grava o evento na própria outbox, no mesmo `SaveChanges` da
  auditoria do canal. `Tv` assina o evento e grava a trilha direto no banco, sem fila em memória. O inbox do
  schema `tv` usa o id do evento como chave, então uma reentrega não duplica a linha. O teto diário da trilha
  por usuário continua valendo. A abertura leva IP e User-Agent, e a limpeza diária apaga da outbox de
  `Devices` as cópias entregues com mais de 30 dias, o mesmo prazo da trilha de comandos da TV.
- **Nightly antes da versão (esclarece o ADR 0019).** A confirmação da Nightly no commit da ponta da
  `develop` é pré-requisito obrigatório do PR de versão (`chore: release x.y.z`). Ela continua sendo uma
  etapa operacional: o workflow de Deploy não consulta o resultado da Nightly e o `gate` dele só confere o
  assunto do commit. Quem prepara a versão confere o SHA e o resultado da execução antes de abrir o PR.

## Consequências

- Quem lê o ADR 0021 deve consultar este registro no ponto do registro de uso da TV; o restante do ADR 0021
  continua valendo, e o [ADR 0026](0026-esclarecimentos-dos-adrs-0016-e-0021.md) segue valendo nos seus pontos.
- O registro deixa de ser de melhor esforço: a entrada fica na outbox e é reentregue por até 8 tentativas; se todas falharem, vai para dead-letter.
- Como a Nightly não é conferida por automação, uma versão pode ser publicada sem ela se a etapa for
  esquecida. Automatizar a conferência exige decisão própria.

## Alternativas consideradas

- **Editar os ADRs 0019 e 0021 no lugar:** apaga o texto aceito e o motivo da mudança.
- **Fazer o Deploy exigir a Nightly verde:** fecha a lacuna, mas muda o fluxo de publicação e fica para
  decisão própria.
