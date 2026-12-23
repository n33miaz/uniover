# 0045. O que a aprovação de aparelho no PC protege

- **Status:** Aceito
- **Data:** 23/12/2026

## Contexto

O agente só atende pelo app um aparelho que consta como aprovado. Onde isso acontece hoje:

- **Pergunta.** Por padrão não há janela: com `pc_device_prompt` desligado, o primeiro pedido de cada aparelho é
  aprovado e registrado na hora, pela permissão dada na instalação (`config.py`, `core/pc/devices.py`). Ligado, o
  agente abre uma janela no desktop do usuário (`adapters/pc_approval_prompt.py`, `adapters/pc_dialog.py`) e, enquanto
  ela está aberta, recusa a entrada remota que ele mesmo injetaria (`adapters/pc_input_guard.py`).
- **Registro.** As decisões ficam em `runtime\pc-devices.json`, na instalação do usuário (ADR 0017,
  `adapters/pc_device_store.py`).
- **Cobrança.** Quem confere a decisão antes de agir é o próprio processo do agente (`core/pc/devices.py`,
  `core/pc/lane.py`, `core/pc/direct.py`).

As três partes estão na sessão do usuário, com o privilégio dele. Faltava dizer por escrito contra quem a aprovação
serve.

## Decisão

A aprovação no PC **protege contra quem está de fora**: um aparelho, uma conta ou a rede. Ela **não protege contra
programas que já rodam como o mesmo usuário do Windows**, que já podem usar o teclado, o mouse e a tela dessa sessão.

É o mesmo risco aceito no ADR 0036 para a ponte até a tela de bloqueio.

A aprovação também não é mais forte do que a configuração: com a pergunta desligada, um aparelho novo que a API
autoriza para o PC é aprovado sem ninguém no PC.

## Consequências

- Nada muda no produto. A janela e o arquivo de registros não são tratados como barreira contra programas locais, e
  nenhum texto do produto ou da documentação deve prometer isso.
- Uma mudança que queira oferecer essa barreira precisa levar **juntas** para o serviço protegido a cobrança, a
  decisão e o registro. Isso inclui a própria entrada remota, porque o que for conferido só no agente continua ao
  alcance do mesmo usuário.
- Essa mudança altera os itens 1 e 2 da decisão do ADR 0036 (o que o serviço e o ajudante fazem), pede revisão de
  segurança e precisa de um ADR novo.

## Alternativas consideradas

- **Guardar os registros e fazer a pergunta no serviço protegido (`UniOverDesktop`, ADR 0036):** não entra agora.
  - O serviço é opcional, e o ajudante dele não cria janela (ADR 0036, item 2).
  - O ajudante aceita pedidos de qualquer programa do mesmo usuário e da mesma sessão, com integridade média ou
    acima (`core/pc/secure_desktop.py`). A trava do ADR 0041, quando ligada, cobre só o agir no desktop seguro.
  - A conferência que usa a aprovação roda no agente do usuário. Mover só a pergunta e o registro apenas mudaria a
    fraqueza de lugar.
  - Uma barreira de verdade exige a entrada remota dentro do serviço, com o custo descrito acima, e acrescenta uma
    janela no desktop seguro a cada aprovação nova.
