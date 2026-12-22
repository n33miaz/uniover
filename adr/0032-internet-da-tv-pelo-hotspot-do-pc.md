# 0032. Internet da TV pelo hotspot móvel do PC

- **Status:** Proposto
- **Data:** 05/12/2026

## Contexto

O dono quer que o PC com o agente possa compartilhar a própria conexão para a TV seguir com internet. O
pedido vem com três condições: ser opcional, mostrar um aviso e exigir a passkey.

O Windows oferece quatro caminhos para um PC virar ponto de acesso:

1. **Rede hospedada** (`netsh wlan hostednetwork`): depende de o driver do Wi-Fi a suportar.
2. **Hotspot móvel** (Wi-Fi Direct mais o compartilhamento de conexão do Windows): é o botão das
   Configurações. Um programa comum o consulta e o comanda pela API WinRT `NetworkOperatorTetheringManager`.
3. **Compartilhamento de conexão manual** (ICS pelo COM `HNetCfg`): exige administrador.
4. **Ponte de rede:** exige administrador.

**Medido em 05/12/2026**, no PC de desenvolvimento desta frente, só com leituras. Não se sabe se é o mesmo
hardware do PC do agente.

| O quê | Resultado |
|---|---|
| Windows | 11 Pro, compilação 26300, sessão sem elevação (nível de integridade médio) |
| Placa Wi-Fi | Intel/Killer AX1650i (Wi-Fi 6), driver 24.40.0.4, 2,4 e 5 GHz |
| Rede hospedada | `netsh wlan show drivers`: "Rede hospedada compatível: Não". O caminho 1 não existe aqui |
| Wi-Fi Direct | 2 adaptadores virtuais "Microsoft Wi-Fi Direct Virtual Adapter", desconectados |
| Capacidade do hotspot | `GetTetheringCapabilityFromConnectionProfile`: `Enabled`, sem elevação |
| Estado do hotspot | `Off`; no máximo 8 aparelhos (`MaxClientCount`), 0 conectados |
| Saída para a internet | cabo (tipo de interface 6), tarifa `Unrestricted`. O rádio Wi-Fi está livre |
| Serviços | `icssvc` (hotspot móvel) manual e parado antes da primeira consulta; `SharedAccess` (ICS) manual e rodando |
| Efeito da consulta | a leitura inicia o `icssvc`: ele tem início por gatilho de RPC, e o processo próprio dele nasceu no mesmo segundo da consulta (19:38:41). O hotspot seguiu `Off`, e o serviço voltou a parar sozinho em menos de 45 minutos (o momento exato não foi medido). Nada disso pede elevação |
| Outros adaptadores | comutadores virtuais do Hyper-V e do WSL e dois adaptadores de VPN |
| Tempo da consulta | cerca de 0,6 s por leitura do adaptador (a partida do PowerShell); 1,7 s contando também a partida do Python |

**Ainda não medido**, porque nesta fase era proibido ligar o hotspot ou mudar a rede:

- se `StartTetheringAsync` funciona sem elevação num programa comum (as Configurações não pedem UAC, mas
  isso não prova nada para o agente);
- o desligamento automático do Windows quando nenhum aparelho fica conectado, e depois de quanto tempo;
- quanto tempo o `icssvc` iniciado pela consulta leva para parar sozinho;
- em que banda o Windows sobe o ponto de acesso, e se a TV consegue entrar nela;
- a convivência com o Hyper-V e o WSL, que também usam o compartilhamento de conexão;
- a TV na faixa do hotspot (192.168.137.0/24, que o ICS distribui) e o reencontro dela pelo `tv_id_hint`.

**Para que serve, e para que não serve.** O hotspot reparte a internet que o PC já tem.

- Se o PC chega à internet pelo mesmo roteador da TV, o hotspot só ajuda quando o Wi-Fi entre a TV e o
  roteador falha e a internet do roteador continua no ar. Exemplos: o rádio do roteador travou, ou o sinal
  não chega à TV.
- Se a internet da casa cai, o PC também fica sem internet e o hotspot não muda nada. Nesse caso só ajuda uma
  segunda saída, como um celular por USB ou um modem 4G.

## Decisão

1. **Caminho único: o hotspot móvel por WinRT.**
   - Roda sem elevação e pelo `powershell.exe` do sistema, com um script fixo e sem janela. É o mesmo padrão
     do "Tocando agora" (`pc_media_session.py`), sem biblioteca nova.
   - Rede hospedada, ICS manual e ponte ficam recusados (ver Alternativas).
2. **O nome da rede e a senha nunca passam pelo agente.**
   - O dono configura o hotspot uma vez nas Configurações do Windows e conecta a TV a ele uma vez, à mão.
   - O agente nunca chama `GetCurrentAccessPointConfiguration` (devolve o nome e a senha) nem
     `ConfigureAccessPointAsync`.
   - A consulta devolve só valores fixos e contagens: capacidade, estado, tipo de saída, se a conexão é
     tarifada, aparelhos conectados e o máximo. Um teste confere o script.
3. **Chave local, desligada por padrão.**
   - `pc_hotspot` (`UNIOVER_PC_HOTSPOT`) nasce `false` e só muda no próprio PC (`agent.toml` ou variável).
   - Nenhum comando da API a liga.
   - Desligada, o agente nem monta a consulta.
4. **O agente nunca mexe no sistema por conta própria:** nada de registro em `HKLM`, firewall, serviço, ICS
   manual ou opção de desligamento automático do Windows. A única marca da consulta é o próprio Windows
   iniciar o `icssvc` por gatilho; por isso ela só roda sob pedido, nunca numa varredura periódica.
5. **Fatias**, cada uma só com a anterior verde:
   - **Fatia 1 (esta):**
     - a porta `HotspotProbe`;
     - o adaptador `WindowsHotspotProbe`, só de consulta;
     - a chave `pc_hotspot` e a montagem `hotspot_probe`.
     Nada é declarado ao app.
   - **Fatia 2:**
     - o comando local `uniover-agent pc-hotspot status`, só de leitura;
     - o roteiro de medição no PC do agente. O dono liga o hotspot à mão nas Configurações e confere os itens
       "ainda não medido".
   - **Fatia 3:**
     - a capacidade `pc.hotspot.v1` no `hello`, só com a chave ligada;
     - a consulta pelo app, só para o dono (convidado recebe 403).
   - **Fatia 4:** ligar e desligar pelo app (`StartTetheringAsync` e `StopTetheringAsync`), com:
     - aviso na tela do app antes de confirmar: o que muda, os riscos abaixo, que o PC precisa ficar ligado e
       que a TV precisa já conhecer a rede;
     - confirmação por passkey com `StepUp.Policy("devices.pc-hotspot")`, no mesmo mecanismo do
       `devices.pc-power`. Uma diferença: no `devices.pc-power` o convidado segue sem passkey; aqui ele recebe
       403. O convidado não tem passkey, e a senha dele não substitui a passkey (`GuestStepUpActions` é uma
       lista fechada);
     - aviso no próprio PC enquanto o hotspot estiver ligado pelo app;
     - duração máxima como parâmetro com padrão, desligando sozinho no fim;
     - limite de pedidos por hora e auditoria (quem, quando, qual PC, resultado);
     - recusa quando a capacidade não é `enabled`, e aviso a mais quando a saída é tarifada;
     - recusa enquanto não houver um jeito medido de separar o cabo físico de um adaptador virtual de VPN (ver
       ameaças).
   - **Fora do plano:** pôr a TV no hotspot sozinha, pelo ADB. Exigiria mandar a senha da rede à TV.

## Modelo de ameaças

| Ameaça | Mitigação |
|---|---|
| Conta do app tomada liga o hotspot | A chave local nasce desligada e só muda no PC. Ligar exige passkey recente e é só do dono. Há aviso no PC, duração máxima, limite por hora e auditoria. |
| API comprometida manda ligar | Só funciona com a chave local ligada. O aviso no PC e a duração máxima limitam o tempo de exposição. O agente nunca recebe nem devolve o nome da rede ou a senha. |
| Vizinho entra no hotspot | Usa a proteção do próprio Windows (WPA2/WPA3) com a senha que o dono escolheu. O roteiro recomenda senha longa. O app mostra quantos aparelhos estão conectados, e o Windows aceita no máximo 8. |
| Quem entra no hotspot alcança o PC e o que o PC alcança | O ICS faz NAT para tudo que o PC alcança: a rede de casa e, se houver, uma VPN. O aviso da fatia 4 diz isso. O agente não abre porta (ADR 0007), mas outros serviços do PC ficam visíveis a quem entrar. Com VPN de trabalho ativa, ligar é recusado. Como o tipo de interface não separa cabo de VPN (as duas dão 6 aqui), a fatia 4 só entra com essa separação medida. |
| Consulta repetida mantém o serviço do hotspot acordado | A leitura só roda sob pedido (comando local ou o app, só para o dono), nunca em varredura. O `icssvc` acordado não liga o hotspot. |
| Dado da rede vaza para o app ou para o registro | A consulta não lê nome, senha, perfil nem endereço de aparelho; um teste confere o script. Os testes nunca consultam a máquina de quem os roda (guarda no `conftest`). |
| Franquia gasta numa saída tarifada | A consulta informa `metered` (custo fixo, variável ou roaming), e o app avisa antes de ligar. |
| O PC dorme ou desliga com a TV no hotspot | O hotspot cai junto. A TV volta sozinha à rede de casa se ainda a conhecer. O aviso diz que o PC precisa ficar ligado. |

## Consequências

- **Hardware:** funciona só no Windows, com placa Wi-Fi que suporte Wi-Fi Direct. Num PC só com cabo, a
  capacidade esperada é `hardware` (não medido) e o app não oferece a opção.
- **Saída pelo próprio Wi-Fi:** o mesmo rádio atende o roteador e a TV, na mesma banda e no mesmo canal, e a
  velocidade se divide entre os dois. Com cabo, o rádio fica só para a TV.
- **Controle da TV:** a TV muda de endereço (192.168.137.x). O controle depende de o agente reencontrá-la, o que
  é medido na fatia 2.
- **Desligamento automático:** se o Windows desligar o hotspot sem aparelhos, a TV não volta a ele sozinha. O
  agente não muda essa opção, porque ela fica em `HKLM` e exige administrador.
- **Serviço do Windows:** cada consulta pode iniciar o `icssvc`. É o mesmo que abrir a página do hotspot nas
  Configurações, mas é uma mudança visível no estado dos serviços.
- Esta fatia não muda o comportamento do agente por conta própria: a consulta só existe com a chave ligada, e o
  único chamador é o comando local `pc-hotspot` (somente leitura), que nada liga nem configura.

## Alternativas consideradas

- **Rede hospedada (`netsh wlan hostednetwork`):** o driver medido não a suporta, e drivers Wi-Fi recentes em
  geral também não.
- **ICS manual ou ponte de rede:** exigem administrador e deixam configuração de adaptador que sobrevive ao
  agente.
- **Biblioteca WinRT para Python:** seria dependência nova para três chamadas. O PowerShell do sistema já é o
  padrão do agente para WinRT.
- **Roteador 4G de reserva:** resolve a queda da internet da casa, que o hotspot não resolve. Fica como
  recomendação no roteiro, fora do software.
- **TV entra no hotspot pelo ADB:** exigiria mandar a senha à TV. Recusado.
