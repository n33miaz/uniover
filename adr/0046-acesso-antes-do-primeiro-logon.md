# 0046. Acesso ao PC antes do primeiro logon

- **Status:** Aceito em 23/12/2026 (opção B, desligada por padrão; em implementação, falta conferir num PC real)
- **Data:** 23/12/2026

## Contexto

Depois de uma queda de energia ou de um reinício, o PC liga e para na tela de entrada do Windows. Enquanto ninguém
entra:

- **O agente não roda.** Ele sobe por uma tarefa ao entrar no Windows, interativa e sem privilégio
  (`apps/agent/tools/install-windows.ps1`), e o token dele fica no Cofre de Credenciais da conta (ADR 0017).
- **O controle na tela de bloqueio não ajuda.** O serviço `UniOverDesktop` só mantém o ajudante quando há um usuário na
  sessão do console, e o ajudante só atende o agente desse usuário (ADR 0036).
- **O app só informa.** O serviço de presença (ADR 0025) conta que o PC está "Ligado, sem sessão" e não recebe nada. Ele
  é opcional e tem comando e pedido de administrador próprios; sem ele, o PC aparece fora do ar.

Quem está longe sabe, no melhor caso, que o PC voltou, mas precisa que alguém vá até ele digitar a senha. A issue #728
pede para ver a tela de entrada e entrar pelo celular. O ADR 0025 deixou esse caso para uma decisão própria, porque ele
muda contra o que o PC está protegido: hoje, antes do logon, nada do UniOver aceita uma conexão de fora.

Três limites valem para qualquer opção:

- o PC precisa ligar sozinho (ADR 0027), e um PIN do BitLocker na partida para tudo antes do Windows;
- a rede precisa subir sem ninguém entrar. Fora de casa, o canal direto pode usar ICE/TURN conforme o ADR 0060; TURN
  precisa estar configurado pela API e alcançável antes do logon. A VPN permanece uma opção, e o Tailscale no Windows
  só conecta antes do logon no modo sem supervisão;
- se o Windows exigir Ctrl+Alt+Del antes da senha, ele continua sendo apertado no teclado do PC (ADR 0036).

## Opções

### A. Nada além da presença

- **O que a pessoa ganha:** saber que o PC voltou e que ninguém entrou. Para usar, alguém entra no próprio PC.
- **O que roda antes do logon:** só o serviço de presença, como `LocalService`, que já existe.
- **O que fica exposto se falhar:** se o PC está ligado, desde quando e se há sessão. Ele não tem tela, entrada nem
  comando.
- **Instalação e remoção:** `uniover-agent presence install` e `uninstall`, fora do pedido único do instalador, com um
  pedido de administrador cada.

**Logon automático do Windows.** A pessoa pode ligá-lo por conta própria; o UniOver não o liga, não o oferece e não
guarda a senha (ADRs 0025 e 0027). O agente então sobe sozinho, mas a escolha expõe o seguinte:

- quem ligar o PC entra na conta aberta, sem senha: arquivos, navegador, contas conectadas e a rede da casa;
- a senha fica guardada no próprio PC. Conforme o modo de ligar, em texto legível no registro ou como segredo do
  sistema, que um administrador do PC consegue recuperar;
- a Microsoft só o recomenda para um PC em lugar fisicamente protegido.

### B. Modo limitado à tela de entrada

- **O que a pessoa ganha:** ver a tela de entrada no celular, digitar a senha ou o PIN do Windows e entrar. Daí em
  diante o agente sobe pela tarefa de sempre. Antes disso não há arquivos, comandos, TV, área de transferência nem som.
- **O que roda antes do logon:**
  - o serviço de presença, sem mudança;
  - o `UniOverDesktop` (`LocalSystem`, sem rede), que passa a lançar o ajudante sem privilégios também na tela de
    entrada, só enquanto ninguém entrou no Windows;
  - uma peça de rede nova, como `LocalService`, com SID e credencial próprios. Ela recebe o celular pelo canal direto e
    fala com o ajudante por um pipe local só dela. É separada porque o serviço de presença promete não receber nada (ADR
    0025) e porque rede e poder de `SYSTEM` não ficam no mesmo processo (ADR 0036).
- **Regras:**
  - **Só quem pareou.** A API só atende a conta que pareou aquele PC, a mesma regra do ADR 0041.
  - **Confirmação obrigatória.** Cada conexão pede a passkey, e o ajudante confere a prova com as chaves fixadas no PC.
    No ADR 0041 a trava é opcional; aqui, sem `unlock.json` válido, o modo não existe.
  - **Prova própria.** A prova diz que é para a tela de entrada. A da tela de bloqueio não serve aqui, nem o contrário.
    A janela continua no máximo de 120 s.
  - **Só tela e entrada**, e só no desktop da tela de entrada (`Winlogon`), nunca no do usuário.
  - **Acaba no logon.** Qualquer pessoa que entre, no PC ou de longe, fecha as conexões e encerra o ajudante do modo. Na
    dúvida sobre haver alguém logado, o modo fica fechado.
  - **A senha não fica.** Ela só passa pelo canal direto, nunca pela nuvem, e não é guardada nem registrada.
- **O que fica exposto se falhar:**
  - **Peça de rede:** é a primeira do UniOver que recebe dados de fora antes do logon. Tomada, dá o poder de um
    `LocalService` e enxerga a tela e o que for digitado numa conexão confirmada, inclusive a senha. Sem prova, o
    ajudante a recusa.
  - **Ajudante:** se aceitasse alguém sem prova, daria o mesmo que estar diante do teclado: a lista de contas, o botão
    de desligar e os menus de rede e de acessibilidade. Ainda faltaria a senha do Windows. **Numa conta sem senha, a
    confirmação seria a única barreira.**
  - **API:** é o risco residual dos ADRs 0025 e 0041. Ela assina as provas e entrega a página onde a senha é digitada.
  - **Celular:** a passkey pode estar no mesmo aparelho do app (ADR 0041). Quem tem o celular e o desbloqueio dele chega
    à tela de entrada, não à conta.
- **Instalação:** dentro do pedido único. O instalador já leva o `UniOverDesktop`; entrariam junto o serviço de
  presença, a peça de rede e a regra de Firewall dela, e o modo seria mais um item da lista mostrada antes do pedido.
  **Chega desligado:** ligar usa a janela do código do ADR 0042, na mesma elevação ou numa posterior. Um PC já instalado
  pede uma elevação a mais.
- **Remoção:** desligar a trava desliga o modo. `uniover-agent secure-desktop uninstall` e o desinstalador tiram a peça
  de rede, a regra e a credencial. Revogar o PC no app invalida a credencial e fecha a conexão.

### C. O agente inteiro como serviço

- **O que a pessoa ganha:** tudo antes do logon, inclusive o controle da TV e os arquivos.
- **O que roda antes do logon:** o agente todo. Nenhuma conta serve bem:
  - `LocalSystem` tem poder total sobre o PC;
  - a conta da pessoa exige guardar a senha dela no Windows, o que os ADRs 0025 e 0027 recusam;
  - `LocalService` não abre os arquivos nem o Cofre de Credenciais da pessoa, então deixa de ser o agente inteiro.

  Em qualquer uma, um serviço não vê a tela: o ajudante do ADR 0036 continua necessário, e o que depende da sessão (som,
  área de transferência, ícone) pede um segundo processo depois do logon.
- **O que fica exposto se falhar:** com `LocalSystem`, um defeito em qualquer função (arquivos, TV, abrir programas,
  atualização) vale o PC inteiro. A senha do Windows deixa de separar a conta do app dos arquivos, e o token do agente
  sai do cofre da pessoa.
- **Instalação e remoção:** cabe no pedido único, mas o agente, o Python e a atualização automática precisam ir para uma
  pasta protegida, e cada atualização passa a trocar código com poder total. A remoção tira o serviço, a pasta e a
  credencial, e devolve a tarefa ao entrar no Windows.

### Comparação

| | A. Só presença | B. Tela de entrada | C. Agente inteiro |
|---|---|---|---|
| Entrar no Windows de longe | Não | Sim, digitando a senha | Sim, digitando a senha |
| Arquivos, comandos e TV antes do logon | Não | Não | Sim |
| Aceita conexão de fora antes do logon | Não | Sim, com confirmação a cada conexão | Sim, sempre |
| Maior poder de quem lida com a rede | `LocalService`, só envia | `LocalService` | `LocalSystem` |
| O que ainda protege os arquivos | Senha do Windows | Senha do Windows | Só as regras do agente |
| Pedido de administrador | À parte, já existe | No pedido único, desligado | No pedido único |

## Decisão

**Opção B, aceita pelo dono em 23/12/2026.** Até ela ficar pronta, vale a A. A decisão fixa quatro pontos:

- **Desligada por padrão.** Instalar ou atualizar não liga o modo; só uma escolha explícita no PC liga.
- **Confirmação no celular** a cada conexão, com a passkey.
- **Só a tela de entrada.** A conexão mostra essa tela e digita nela, e não alcança mais nada.
- **Acaba no logon.** Quando alguém entra no Windows, a conexão fecha.

A B entrega o que falta depois de uma queda, que é digitar a senha, sem guardá-la e sem tirar do Windows a tarefa de
proteger a conta. A C só acrescenta TV e arquivos antes do logon, e cobra por isso o poder total sobre o PC.

A B se apoia em peças ainda não confirmadas. O lançamento do ajudante não foi conferido numa tela de bloqueio real
(`apps/agent/README.md`), e a rota de aprovação do ADR 0041 vem desligada. **Por decisão do dono em 31/12/2026, as partes
são construídas antes dessa conferência, mas o modo não é oferecido a mais ninguém antes de as duas funcionarem num PC
real.** Até lá ele continua desligado por padrão.

### Testes que precisam existir antes de qualquer opção além da A

Na B:

1. Sem prova válida, a tela de entrada não é vista nem recebe entrada; só o estado responde.
2. Uma prova de outro PC, vencida, repetida ou feita para a tela de bloqueio é recusada.
3. Sem `unlock.json`, ou com ele ilegível ou alterável por outra conta, o modo não abre.
4. Conta que não pareou o PC, mesmo de administrador do app, não recebe prova.
5. Quando alguém entra no Windows, as conexões fecham e nenhum pedido posterior é atendido, nem um já na fila.
6. Uma sessão desconectada (troca de usuário) conta como alguém logado. Uma falha ao ler as sessões nunca conta como
   "ninguém logado".
7. O modo recusa todo pedido que não seja estado, prova, tela ou entrada, e todo desktop que não seja o `Winlogon`.
8. Só a peça de rede fala com o ajudante do modo. Outro processo, inclusive o serviço de presença, é recusado sem
   leitura.
9. O texto digitado nunca aparece em registro, auditoria, erro ou mensagem à API.
10. Revogar o PC no app fecha a conexão aberta e invalida a credencial.
11. Tentativas são limitadas por conta e por PC, e cada aprovação ou recusa deixa uma linha na auditoria.
12. Recusar o pedido de administrador não muda nada. Instalar deixa o modo desligado. Remover não deixa serviço, regra,
    credencial nem arquivo.
13. Num PC real, com reinício e corte de energia: entrar pelo celular, o modo encerrar e o agente assumir.

Na C, além dos itens 9 a 13: cada função do agente recusa agir antes do logon sem uma permissão própria, e a atualização
nunca executa como serviço algo que um usuário comum possa alterar.

### Primeira fatia

O serviço passa a **reconhecer** a tela de entrada sem ninguém logado e registra no log que o modo abriria ou por que
não. Não lança ajudante, não cria pipe e não abre rede, então nada fica mais exposto, e a regra que decide tudo é
conferida cedo num PC real. São seis arquivos, em `apps/agent/`:

| Arquivo | O que muda |
|---|---|
| `src/uniover_agent/core/pc/prelogon.py` (novo) | A regra: aberto só com o modo ligado, a trava válida e a certeza de que ninguém entrou |
| `src/uniover_agent/adapters/secure_desktop_windows.py` | Lê todas as sessões e separa "ninguém" de "não deu para ler" |
| `src/uniover_agent/composition/secure_desktop.py` | Consulta a regra a cada volta do serviço e registra só as mudanças |
| `tests/test_prelogon_rules.py` (novo) | Itens 3 e 6 da lista acima |
| `tests/test_secure_desktop_win32.py` | A leitura das sessões, com falha em uma delas |
| `README.md` | O roteiro do teste com reinício e corte de energia |

Depois vêm a prova própria, o ajudante na tela de entrada, a peça de rede, a API, o instalador e o app. As partes, a
ordem e o teste que prova cada uma estão no [plano de implementação](../docs/plans/prelogon-access.md).

## Consequências

- **Com a A:** nada muda no produto. A issue #728 fica atendida só na tela de bloqueio, e a documentação diz isso.
- **Com a B:**
  - um PC com o modo ligado passa a aceitar, antes do logon, uma conexão confirmada. O texto que oferece o modo diz isso
    e recomenda uma senha em toda conta do Windows;
  - há mais uma peça com rede e mais código ao lado do `SYSTEM`, e toda mudança neles pede revisão de segurança;
  - essas peças rodam uma cópia protegida, que a atualização do agente não renova: atualizá-las pede administrador;
  - os itens 1 a 4 da decisão do ADR 0036 só mudam para a tela de entrada. Na tela de bloqueio tudo segue como está.
- **Com a C:** os ADRs 0017, 0025, 0027 e 0036 precisam ser revistos antes de qualquer código.

## Alternativas consideradas

- **Dar tela e entrada ao serviço de presença:** quebraria a promessa de não receber nada, e quem só quer saber se o PC
  voltou levaria junto uma porta de entrada.
- **Deixar o `UniOverDesktop` falar com a rede:** poria dados de fora no processo com mais poder (ADR 0036).
- **Aceitar a conexão sem confirmação, só com a conta do app:** uma sessão do app tomada chegaria à tela de entrada.
- **Guardar a senha para entrar sozinho, ou retomar o *credential provider* (ADR 0025):** o primeiro guarda a senha; o
  segundo põe código nativo na tela de entrada sem ganho sobre digitar.

## O que falta conferir num PC real (hipóteses)

- O ajudante lançado antes do logon enxerga a tela de entrada e digita nela.
- A tela de entrada aceita a senha e o PIN digitados assim.
- O Wi-Fi conecta antes do logon. Uma rede salva só para uma conta do Windows pode não conectar.

## Fontes

- Microsoft Learn, logon automático: `windows/win32/secauthn/protecting-the-automatic-logon-password` e
  `troubleshoot/windows-server/user-profiles-and-logon/turn-on-automatic-logon`.
- Tailscale, modo sem supervisão: tailscale.com/kb/1088/run-unattended.
- Acesso de qualquer rede e requisitos do TURN: [ADR 0060](0060-pc-access-from-any-network.md).
