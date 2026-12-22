# 0036. Controle e tela do PC no desktop seguro (tela de bloqueio, UAC e Ctrl+Alt+Del)

- **Status:** Proposto
- **Data:** 06/12/2026

## Contexto

Com a sessão aberta e a tela bloqueada, o Windows troca o desktop de entrada para o desktop seguro
(`winsta0\Winlogon`). O mesmo acontece no pedido do UAC e na tela do Ctrl+Alt+Del. O agente roda como o usuário,
no desktop `Default`, e um processo do usuário não enxerga nem digita no desktop seguro. Por isso o controle e
a tela do PC param exatamente na senha. A correção da issue #1037 só faz o app mostrar "bloqueado" e voltar
sozinho depois do desbloqueio. Ela não deixa digitar a senha (#1036, #728).

O ADR 0025 separou o serviço de presença (`LocalService`, sem entrada nem captura) do desbloqueio de longe
(fatia 2, um *credential provider*). Os programas de controle remoto que funcionam na tela de bloqueio (Unified
Remote com o serviço ligado, RustDesk, AnyDesk, Parsec, o Chrome Remote Desktop) usam outro caminho, mais simples:
um serviço como `LocalSystem` lança um processo auxiliar na sessão do console, no desktop `Winlogon`, e esse
processo segue o desktop de entrada para injetar entrada e capturar a tela.

## Decisão

1. **Serviço `UniOverDesktop`.** Um serviço do Windows à parte, como `LocalSystem`, com início automático. O token
   do serviço fica restrito a `SeTcbPrivilege`, `SeAssignPrimaryTokenPrivilege`, `SeIncreaseQuotaPrivilege` e
   `SeChangeNotifyPrivilege`. O serviço não abre porta de rede. A única tarefa dele é manter um ajudante vivo na
   sessão do console:
   - acompanha `WTSGetActiveConsoleSessionId` e o usuário dessa sessão (`WTSQueryUserToken`);
   - duplica o próprio token (`DuplicateTokenEx`), tira da cópia todo privilégio menos
     `SeChangeNotifyPrivilege` (antes de o ajudante existir), troca a sessão
     (`SetTokenInformation(TokenSessionId)`) e cria o ajudante suspenso com `CreateProcessAsUserW` no desktop
     `winsta0\winlogon`, sem janela, com ambiente mínimo (lista de permitidos), num job que o encerra junto com
     o serviço e não deixa sair dele; confere a sessão do processo e só então solta a thread;
   - relança o ajudante com espera crescente se ele cair ou se a sessão mudar.
2. **Ajudante.** O ajudante já nasce sem os privilégios do serviço e confere o próprio token ao subir: se sobrou
   algum, sai. Uma única thread segue o desktop de entrada (`OpenInputDesktop` + `SetThreadDesktop`) e faz o
   `SendInput` e a captura, só num desktop da lista de permitidos (`Winlogon`); no `Default` ou em outro, recusa.
   O ajudante não cria janela e não carrega a bandeja nem as telas de aprovação.
3. **Ponte local.** O agente do usuário fala com o ajudante por um pipe nomeado da sessão
   (`\\.\pipe\UniOverDesktop-<sessão>`):
   - dono `SYSTEM`, DACL protegida só com o `SYSTEM` e o usuário da sessão, rótulo de integridade média,
     `PIPE_REJECT_REMOTE_CLIENTS` e primeira instância exclusiva (depois dela, o nome não fica livre enquanto o
     ajudante roda);
   - o ajudante confere o processo do outro lado: mesma sessão, mesmo usuário, integridade média ou acima;
   - o cliente confere que o pipe é do `SYSTEM` e da mesma sessão antes de mandar qualquer coisa, e abre o pipe
     só para identificação (`SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`): o outro lado nunca age como o
     usuário;
   - um segredo novo a cada início do ajudante, num arquivo em `%ProgramData%\UniOver\desktop` que só o usuário
     da sessão lê, abre a conversa (`hello`);
   - protocolo com versão, limites de tamanho e de taxa (parâmetros), e operações fechadas: `state`, `input`
     (no máximo 256 eventos) e `capture` (um recorte em RGB).
4. **Quando o ajudante age.** O agente continua fazendo tudo no desktop `Default`. Só quando o `SendInput` do
   usuário falha porque a tela está bloqueada, ou quando a captura vê outro desktop, ele passa pela ponte. Sem o
   serviço, ou com o parâmetro `secure_desktop_helper = false`, vale o comportamento da #1037.
5. **Auditoria.** O serviço e o ajudante gravam em `%ProgramData%\UniOver\desktop\logs` as sessões, os desktops,
   os PIDs, as recusas e contagens por minuto. O segredo e o conteúdo digitado nunca entram no log.
6. **Instalação e remoção.** O instalador do agente pede um UAC a mais (`-SecureDesktop on`, padrão). O código e o
   Python do serviço ficam em `%ProgramFiles%\UniOver\desktop`, fora do alcance do usuário. Recusar o UAC não muda
   nada. `uniover-agent secure-desktop install|uninstall|status` instala, remove e mostra o estado. O desinstalador
   do agente remove o serviço pelo mesmo comando.

## Modelo de ameaça

- **Outro usuário do PC, a rede ou um processo de integridade baixa ou AppContainer:** a ACL do pipe, o rótulo de
  integridade, a conferência do processo cliente e o segredo legível só pelo usuário da sessão barram todos.
  O serviço não escuta na rede.
- **Impostor do pipe:** o ajudante cria a primeira instância e sempre deixa uma ouvindo. O cliente recusa um pipe
  que não seja do `SYSTEM` da mesma sessão, e abre só para identificação, então um impostor não ganha o token do
  usuário.
- **Troca entre a abertura e a conferência do pipe:** não há janela. O cliente confere o dono e a sessão no mesmo
  handle que abriu (`GetSecurityInfo` e `GetNamedPipeServerSessionId` sobre ele), não pelo nome, e não escreve
  nada antes disso.
- **Privilégios do ajudante:** o ajudante não herda o `SeTcbPrivilege` nem os outros privilégios do serviço; eles
  saem da cópia do token antes de o processo existir, e o ajudante sai se encontrar algum no próprio token.
- **Nome tomado antes (risco aceito):** o nome é previsível, e um processo local que o crie antes do ajudante impede
  a ponte enquanto o segurar. É só negação do recurso: o cliente não fala com esse pipe, o ajudante registra a
  recusa, sai e o serviço tenta de novo com espera, e vale o comportamento sem o serviço.
- **Troca do código do serviço:** o serviço só roda a cópia em `%ProgramFiles%`. Antes do UAC, o instalador
  confere que nenhum outro usuário comum pode alterar o script elevado.
- **Risco aceito:** um programa malicioso que já roda como o próprio usuário, em integridade média, consegue usar
  a ponte. Ele pode, por exemplo, clicar no "Sim" do UAC quando o usuário for administrador. É o mesmo poder que o
  Unified Remote e os outros controles remotos dão. O dono pediu essa paridade. Desligar é um parâmetro
  (`secure_desktop_helper`) ou `uniover-agent secure-desktop uninstall`.

## Alternativas

- **`SendSAS` (Ctrl+Alt+Del de longe):** não entra agora. Exige a política `SoftwareSASGeneration`, e o Windows
  padrão não pede Ctrl+Alt+Del antes da senha. Se o PC exigir, o Ctrl+Alt+Del precisa ser apertado no teclado.
  Fica como próximo passo.
- **Credential provider (fatia 2 do ADR 0025):** cobre o PC sem ninguém logado, mas é código nativo dentro do
  LogonUI e não resolve o UAC nem a tela do usuário. Continua pendente para o caso depois de um reinício.
- **Dar entrada ao serviço de presença:** misturaria a credencial de rede com o poder de `SYSTEM`. Rejeitado.

## Consequências

- O controle e a tela do PC funcionam na tela de bloqueio, no pedido do UAC e na tela do Ctrl+Alt+Del enquanto a
  sessão do usuário existe. Depois de um reinício, antes do primeiro logon, ainda não funcionam (ADR 0025).
- Mais um serviço do Windows e um pedido de UAC na instalação.
- Fica uma parte do agente que roda como `SYSTEM`: qualquer mudança nela pede revisão de segurança.

## Fontes

- Microsoft Learn: `CreateProcessAsUserW`, `OpenInputDesktop`, `SetThreadDesktop`, `WTSGetActiveConsoleSessionId`,
  `SendSAS`.
- Chromium Remote Desktop: `remoting/host/win/launch_process_with_token.cc`.
- Unified Remote: help.unifiedremote.com/article/77-installing-unified-remote-server-with-the-service-on-windows.

## Atualização (22/12/2026): o instalador automático pede o administrador uma vez só

O item 6 da decisão previa um UAC a mais para o serviço. O instalador automático (`install-windows.ps1`,
`Set-SystemSettings`) agora faz um único pedido de administrador, depois do pareamento, para os ajustes do Windows e
o serviço juntos. O resto do item 6 não muda.
