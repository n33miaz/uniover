# 0025. Acesso ao PC antes do logon e desbloqueio de longe

- **Status:** Proposto
- **Data:** 03/12/2026

## Contexto

O agente sobe por uma tarefa agendada interativa no logon do usuário. O token do dispositivo fica no Cofre de
Credenciais desse usuário, que uma tarefa sem logon (S4U) não abre. Por isso, depois de um reinício sem
ninguém entrar no Windows (queda de energia, atualização), o PC fica fora do alcance do app. Com a sessão aberta
e a tela bloqueada, o agente vê o desktop seguro (`Winlogon`) como "bloqueado", mas um processo do usuário não
enxerga nem digita nesse desktop. Quem está longe de casa fica sem a máquina até alguém entrar nela.

## Decisão

1. **Serviço de presença (fatia 1).**
   - **O que é:** um serviço do Windows separado do agente, instalado uma vez com elevação (UAC) e com início
     automático no boot. Roda como `NT AUTHORITY\LocalService`, com o menor privilégio que dá rede de saída.
   - **Conexão:** disca para fora pelo mesmo WebSocket do ADR 0007. Usa uma credencial própria, o token de
     presença, que a API emite no pareamento com escopo só de presença e que é revogável à parte.
   - **Guarda do token:** DPAPI com escopo de máquina, num arquivo em `%ProgramData%` com ACL só do serviço e
     dos administradores.
   - **O que informa:** ligado desde quando, se há sessão do usuário (nenhuma, aberta ou bloqueada) e se o
     agente da sessão está no ar.
   - **O que não faz:** não recebe entrada, não captura tela e não executa comando. A única ação é "estado".
   - **Sem permissão:** se o dono recusar o UAC, nada muda em relação a hoje.
2. **Desbloqueio de longe (fatia 2, desligado por padrão).**
   - **Componente:** um *credential provider* nativo, carregado pelo LogonUI, que só aceita pedidos do
     serviço por um pipe local com ACL de SYSTEM.
   - **A senha:**
     - é digitada no aparelho já aprovado, com reautenticação recente (passkey) e confirmação na tela;
     - é cifrada de ponta a ponta para a chave pública da máquina, cuja chave privada é gerada na própria
       máquina e guardada com DPAPI de máquina, então a API só repassa bytes que não consegue ler;
     - é usada uma vez (desbloqueio da sessão ou logon interativo) e descartada.
     - Nunca é gravada nem aparece em log.
   - **Controles:**
     - cada pedido tem um nonce que vale 60 s;
     - no máximo 5 pedidos por hora;
     - trilha de auditoria (pedido, aprovação e resultado), sem conteúdo sensível;
     - chave de desligamento no app e no próprio PC.
   - **Ativação:** a opção `unlock_remote` nasce em `false`.

## Modelo de ameaças

| Ameaça | Mitigação |
|---|---|
| Conta do app tomada | Sem a senha do Windows não há desbloqueio. Passkey recente e confirmação no aparelho. A auditoria avisa o dono. |
| API ou banco comprometidos | Cifra de ponta a ponta para a chave da máquina. A API nunca vê a senha. O token de presença não abre o agente. |
| Programa local sem privilégio | O pipe aceita só SYSTEM. O token de presença fica sob ACL e DPAPI de máquina. |
| Repetição de pedido | Nonce de uso único com validade curta. |
| Força bruta e negação de serviço | Limite por hora e bloqueio do Windows por tentativas. |
| Vazamento em log | O formato do log tem campos permitidos fixos. Há teste que procura a senha nos logs. |

## Consequências

- **Instalação:** passa a ter um passo opcional com elevação. Atualizar o serviço também exige elevação, então
  a atualização automática do agente não substitui o serviço sozinha.
- **Código nativo:** o desbloqueio exige uma DLL nativa (COM) assinada. É a fatia mais cara e só entra com
  este ADR aceito e a fatia 1 verde.
- **Painel:** o app ganha o estado "ligado, sem sessão", hoje invisível.

## Alternativas consideradas

- **Logon automático:** a senha ficaria como segredo do LSA, o que é proibido pelas regras do projeto.
- **RDP pela VPN:** complementa, mas depende de outro programa e não destrava pelo app.
- **Ferramentas de terceiros com serviço (RustDesk, AnyDesk):** põem outro serviço privilegiado de fora no PC
  e não se integram ao app.
- **Tarefa no boot como o usuário (S4U):** não abre o Cofre de Credenciais nem o desktop seguro.
