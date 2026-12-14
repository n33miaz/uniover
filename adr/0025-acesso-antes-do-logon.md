# 0025. Acesso ao PC antes do logon e desbloqueio de longe

- **Status:** Aceito (fatia 1 implementada na `develop`; fatia 2 não prosseguida — ver adendo)
- **Data:** 03/12/2026
- **Adendo:** 12/12/2026 — fatia 2 (credential provider) não prossegue porque o ADR 0036 (PR #1038) oferece
  desbloqueio digitando no desktop seguro sem armazenar nada; mantém-se a fatia 1 (serviço de presença) e a
  nota de escopo pré-logon.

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
     presença. A API o emite sob demanda via `POST /api/v1/devices/agents/{agentId}/presence-token`, autenticado
     pelo token de dispositivo do próprio agente. O token tem escopo só de presença e é revogável à parte.
   - **Guarda do token:** DPAPI com escopo de máquina, num arquivo em `%ProgramData%` com ACL só do serviço e
     dos administradores.
   - **O que informa:** ligado desde quando, se há sessão do usuário (nenhuma, aberta ou bloqueada) e se o
     agente da sessão está no ar.
   - **O que não faz:** não recebe entrada, não captura tela e não executa comando. A única ação é "estado".
   - **Sem permissão:** se o dono recusar o UAC, nada muda em relação a hoje.

## Modelo de ameaças

| Ameaça                           | Mitigação                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conta do app tomada              | Sem a senha do Windows não há desbloqueio. Passkey recente e confirmação no aparelho. A auditoria avisa o dono.                                                                                                                                                                                                                                                                                                                                                                     |
| Banco comprometido (API íntegra) | O banco guarda só texto cifrado em trânsito, nunca a senha. O token de presença não abre o agente.                                                                                                                                                                                                                                                                                                                                                                                  |
| API comprometida                 | Risco residual. A chave da máquina fica fixada no aparelho no pareamento presencial, então a API não troca a chave sem ser notada. Mas a API serve a PWA e pode entregar um script que capture a senha antes de cifrar; não há hoje caminho de confiança fora do controle da API. Mitigações parciais: recurso desligado por padrão, passkey recente, confirmação, limite por hora, auditoria e chave de desligamento. Quem não aceita esse risco mantém `unlock_remote` desligado. |
| Programa local sem privilégio    | O pipe tem ACL só para o SID do serviço de presença e o SYSTEM, e o servidor confere o cliente. O token de presença fica sob ACL e DPAPI de máquina.                                                                                                                                                                                                                                                                                                                                |
| Repetição de pedido              | Nonce de uso único com validade curta.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Força bruta e negação de serviço | Limite por hora e bloqueio do Windows por tentativas.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Vazamento em log                 | O formato do log tem campos permitidos fixos. Há teste que procura a senha nos logs.                                                                                                                                                                                                                                                                                                                                                                                                |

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

## Escopo pré-logon (não coberto por este ADR)

Este ADR cobre o desbloqueio de tela (Win+L / UAC / Ctrl+Alt+Del) com sessão já aberta. **Não cobre**
o acesso após reinicialização sem ninguém logado (pré-logon). O pré-logon exige um canal de presença
(fatia 1) mais um caminho SYSTEM-side de tela/entrada sem token de usuário — trilha separada (ADR 0036).
