# 0027. Volta do PC depois de uma queda de energia

- **Status:** Proposto
- **Data:** 04/12/2026

## Contexto

Quando a energia cai, o PC com o agente desliga sem aviso. Ao voltar a energia, três coisas precisam acontecer
para o app alcançar a máquina de novo:

1. o PC liga sozinho;
2. o Windows sobe e algo do UniOver conecta sem ninguém entrar no Windows;
3. o app mostra que a máquina voltou.

Hoje nenhuma das três está coberta:

- **Ligar sozinho:** depende do BIOS ("ligar quando a energia volta") ou de alguém apertar o botão.
- **Conectar sem logon:** o agente sobe por uma tarefa interativa no logon do usuário (ADR 0017). Uma tarefa no
  boot como o usuário não abre o Cofre de Credenciais, onde fica o token (ADR 0025). Logo, sem logon, nada conecta.
- **Mostrar a volta:** o app só sabe quando o agente conectou. Não sabe quando o PC ligou, então não distingue
  "o PC acabou de voltar" de "o PC está ligado há dias e o agente reconectou".

## Decisão

1. **Nada do agente roda sem sessão.**
   - A única peça que conecta antes do logon é o serviço de presença do ADR 0025 (fatia 1). Ele só informa estado.
   - Este ADR não cria outro jeito de subir no boot: nem tarefa no boot como o usuário, nem logon automático.
   - Depois do logon (local ou remoto), o agente sobe como hoje.
2. **Tempo ligado no `hello`.**
   - O agente manda `uptimeSeconds`: segundos inteiros desde que o Windows ligou, lidos com `GetTickCount64`.
   - Só manda à API que lista `agent.hello.uptime` em `features`. Uma API anterior recusaria o campo.
   - A API calcula "ligado desde" com o **próprio** relógio. O relógio do PC pode estar errado logo depois de
     uma queda.
   - O valor fica só em memória. Não vai para o banco, e um `hello` que só muda esse número não conta como
     "algo novo" para o resumo persistido.
   - A lista de aparelhos mostra "ligado há X (desde Y)" enquanto o agente está conectado.
   - O serviço do ADR 0025 vai mandar o mesmo dado quando existir.
3. **Wake-on-LAN por um vizinho da mesma rede.**
   - O pacote mágico sai de outro aparelho da mesma rede local. Pode ser outro agente do UniOver, com um pedido
     novo da API numa fatia seguinte, ou um ESP32 que não depende do UniOver.
   - O `hello` do agente leva o MAC do próprio PC (`wakeMac`), só à API que lista `agent.hello.wake_mac` em `features`.
   - Os requisitos de BIOS, placa de rede e Windows e o limite do Wi-Fi ficam no README do agente, com o roteiro
     de teste no hardware.
4. **O pedido pela API (`POST /devices/agents/{id}/wake`).**
   - Só o administrador pede. Ele escolhe o PC conectado que manda o pacote (`helperId`), e os dois PCs precisam ter
     sido pareados pela mesma conta: o MAC de um PC nunca vai ao computador de outra pessoa.
   - A API não compara os endereços públicos dos dois PCs: depois de uma queda de energia o roteador costuma voltar
     com outro, e a comparação recusaria justo o caso que importa. Quem escolhe o PC sabe em que rede ele está.
   - O MAC do último `hello` que o trouxe fica em `devices.agents.wake_mac`, porque só serve com o PC desligado. Um
     `hello` sem ele não o apaga; a revogação apaga. Ele não aparece em resposta, auditoria nem registro.
   - Limite de 10 pedidos por hora por conta (`RateLimiting:pc-wake`), além do teto de cada agente. A auditoria guarda
     quem pediu, quando e qual PC (`pc_wake`, `pc_wake_failed`).
   - "Enviado" não quer dizer "ligou": a prova é o agente do PC conectar.

## Modelo de ameaças

| Ameaça | Mitigação |
|---|---|
| O tempo ligado revela a rotina da casa (reinícios, atualizações, ausências) | Só aparece na lista de aparelhos, que é só do dono: convidado recebe 403, como no sistema e na versão. Fica fora dos eventos de presença (SSE) e não é gravado no banco: some quando o agente desconecta. |
| Agente adulterado mente o tempo ligado | O dado é só informativo: nenhuma decisão de acesso depende dele. O contrato limita o valor (inteiro de 0 a 10 anos). |
| Relógio do PC errado depois da queda | A API não usa o relógio do PC. Ela subtrai o tempo ligado do instante em que recebeu o `hello`. |
| Escrita no banco a cada `hello` (o número muda sempre) | O valor não entra na comparação de "algo novo" nem no resumo persistido. Há teste disso. |
| Alguém liga o PC de longe pelo Wake-on-LAN (conta tomada, ou alguém na rede local) | Ligar não dá acesso: o Windows pede logon. Qualquer aparelho da rede local já consegue mandar o pacote mágico; esse é um risco do próprio Wake-on-LAN, e quem não o aceita deixa a opção desligada no BIOS. Na fatia do pedido pelo app: só o administrador, limite por hora e auditoria (quem, quando, qual PC). O MAC do alvo só é mostrado ao administrador. |
| ESP32 comprometido | Ele não guarda credencial do UniOver. Só manda o pacote mágico ao MAC configurado. |
| Logon automático para "voltar sozinho" | Recusado: guardaria a senha como segredo do LSA. |

## Consequências

- O app passa a separar "o PC acabou de voltar" de "o agente só reconectou". O dado cobre o intervalo até o
  serviço de presença existir.
- **Inicialização rápida do Windows:** com ela ativa (ela exige a hibernação ligada), "Desligar" não zera a
  contagem, porque o núcleo hiberna. Reiniciar e a queda de energia com o PC ligado zeram. Por isso o texto da tela
  é "ligado há", não "reiniciado". O roteiro de teste no README do agente confere isso na máquina.
- **Variação de um segundo:** o valor é recalculado a cada `hello`, então o "desde" pode virar o minuto seguinte
  entre um `hello` e outro.
- **O que fica para outras fatias:**
  - o serviço de presença (ADR 0025);
  - a tela do pedido de Wake-on-LAN no app;
  - o tempo ligado no resumo persistido.

## Alternativas consideradas

- **Tarefa no boot como o usuário (S4U):** não abre o Cofre de Credenciais (ADR 0025).
- **Logon automático e bloqueio logo depois:** guarda a senha na máquina e é proibido pelas regras do projeto.
- **O agente mandar a hora do boot (`bootedAt`):** depende do relógio do PC. O tempo ligado mais o relógio da API é
  mais confiável.
- **Gravar o tempo ligado no banco:** exigiria migração e uma escrita a cada reconexão. Com o agente desligado o
  dado não diz nada, porque "visto por último" já cobre esse caso.
