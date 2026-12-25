# 0042. Origem dos valores da trava de tela e passkey das contas convidadas

- **Status:** Proposto
- **Data:** 22/12/2026

## Contexto

O ADR 0041 está quase todo na `develop`, desligado. Duas coisas impedem ligá-lo.

**Valores sem origem confiável.** `%ProgramData%\UniOver\desktop\unlock.json` leva o identificador do PC e as
chaves Ed25519 da API. `Set-UnlockFile` grava o arquivo e não tem chamador, de propósito: quem escolhe esses valores
assina a própria aprovação (comentário em `apps/agent/tools/install-desktop.ps1`). O que existe hoje:

- O identificador é o `slug` do agente, que a API usa na prova (`Features/UnlockApproval/UnlockApproval.cs`, no
  módulo Devices). Ele é único, e o de um agente revogado continua ocupado
  (`Features/ApprovePairing/ApprovePairingHandler.cs`, `Persistence/DevicesDbContext.cs`): parear de novo gera outro.
- O passo elevado roda de uma pasta que o usuário grava: a origem é a pasta do agente
  (`composition/secure_desktop.py`, ADR 0017) e a cópia em `%ProgramFiles%` leva `src`, `pyproject.toml` e
  `uv.lock`, sem `tools` (`apps/agent/tools/install-presence.ps1`).
- A auto-atualização tem uma lista para chaves públicas fixas, `MANIFEST_PUBLIC_KEYS`, mas ela está **vazia** no
  repositório (`adapters/self_update.py`). Não há chave pública embutida que sirva de âncora.

**Contas convidadas.** Elas pareiam e possuem PCs (`/pairing/approve-own`), mas não usam a trava:

- O registro de passkey e a confirmação usam `.RequireAuthorization()`
  (`Features/BeginPasskeyRegistration`, `CompletePasskeyRegistration`, `RequestStepUp` e `ConfirmStepUp`, além de
  `ListPasskeys` e `RenamePasskey`, no módulo Identity). A política padrão é só administrador
  (`UniOver.BuildingBlocks.Web/Authentication/AuthenticationExtensions.cs`).
- Toda política de confirmação também exige administrador (`Security/StepUpAuthorization.cs`,
  `StepUpPolicyProvider`), inclusive a de remover passkey.
- `UnlockApprovalHandler` recusa quem não é administrador antes de olhar o dono do PC.
- O convidado confirma com a senha só `devices.pair-self` (`GuestStepUpActions`), e o app não busca as passkeys dele
  (`apps/web/src/app/modules/settings/security-section.ts`).

## Decisão 1: o dono digita, na janela elevada, um código que o app mostra

Os valores chegam ao passo elevado por um caminho **sem confiança** e só entram no arquivo se conferirem com um código
que a pessoa lê no app, em outro aparelho, e digita.

- **Código.** Os primeiros 80 bits do SHA-256 de `uniover-unlock-trust-v1`, o identificador e as chaves (base64, em
  ordem ordinal), separados por `\n`. São 16 caracteres em base32 de Crockford, em quatro grupos. A conferência ignora
  maiúsculas e hífens e lê `O` como `0`, `I` e `L` como `1`. Trocar qualquer valor muda o código; fabricar outra chave
  com o mesmo código custa cerca de 2^80 tentativas.
- **No app.** Só a conta que pareou aquele PC recebe identificador, chaves e código, pela mesma regra de dono da
  aprovação. O app só mostra o código a quem já tem passkey.
- **No PC.** O agente pede os candidatos à API com o token dele e os passa ao passo elevado como argumento. Eles são
  apenas candidatos. A janela mostra o identificador e um campo; o passo calcula o código dos candidatos, compara com o
  digitado e grava exatamente os bytes conferidos com `Set-UnlockFile`. Não existe parâmetro, variável de ambiente nem
  arquivo para o código: ele só entra pelo teclado nessa janela. Cinco erros ou fechar a janela não mudam nada.
- **Sem terminal.** O PowerShell elevado continua oculto e abre só a janela do Windows Forms.
- **Um pedido de administrador por operação.** Na primeira instalação, a janela usa a mesma elevação que instala o
  serviço e oferece "Agora não". Depois, ligar, trocar a chave ou desligar pede uma elevação cada.
- **Depois de instalado, o código elevado vem de `%ProgramFiles%`.** A instalação passa a copiar os scripts para lá, e
  ligar, trocar e desligar executam essa cópia, que o usuário não grava.
- **Qualquer conta, qualquer servidor.** Não há chave do mantenedor nem endereço fixo: o app já fala com o servidor
  certo, e o passo elevado não abre rede. Um usuário comum do Windows chama um administrador, que digita o código.
- **Troca de chave.** A API publica a atual e a anterior. O operador põe a nova como atual e a velha como anterior; o
  app pede para atualizar cada PC com o código novo; depois o operador tira a anterior. Um PC que ficou só com a chave
  retirada recusa toda prova até ser atualizado.
- **Parear de novo.** O identificador muda e o arquivo antigo passa a recusar toda prova. O agente não lê o
  arquivo (só o serviço pode): ele compara os nomes curtos que o ajudante informa com os candidatos da API e avisa uma
  vez que é preciso ligar de novo. Nunca volta sozinho para o ADR 0036.
- **Aviso.** Com a trava ligada, a resposta do ajudante ao `hello` leva `device` (o identificador fixado) e `keyIds`
  (os nomes das chaves, nunca as chaves); desligada, não leva nenhum dos dois. O agente compara de tempos em tempos
  (`unlock_check_start_seconds` e `unlock_check_interval_seconds`) e o ícone da bandeja mostra um balão por mudança,
  lembrado em disco. Uma chave nova no servidor, com a fixada ainda publicada, não avisa.
- **Comandos.** `uniover-agent secure-desktop lock-on` liga ou atualiza e `lock-off` desliga.
- **Item da bandeja.** Um item do menu do ícone faz o mesmo que os comandos, e o texto diz se ele liga, atualiza ou
  desliga. Só aparece com o serviço instalado e com o recurso oferecido pela API; para saber disso com a trava
  desligada, a conferência também pergunta os candidatos e deixa em `runtime` só a palavra `off`. Um pedido de
  administrador por clique; com o item no menu, o balão aponta para ele em vez do comando.
- **Remoção.** Desligar usa `Clear-UnlockFile`, com elevação e sem nenhum valor; a janela diz que a proteção vai ser
  desligada. Desinstalar o serviço já apaga o arquivo (`install-desktop.ps1`).

### Comparação

| Opção                                       | Quem consegue forjar                                                                              | O que um programa do mesmo usuário ainda faz                                                             | O que a pessoa vê                                  | Custo                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Arquivo assinado com chave fora do ar       | Quem tem a chave; quem troca a chave pública na pasta de origem antes da instalação               | Reapresentar um arquivo antigo válido                                                                    | Nada                                               | Assinar por servidor e por PC, a cada pareamento e troca; guardar a chave              |
| Passo elevado busca na API com código único | A API; quem escolhe o endereço da API, hoje num arquivo do usuário (`adapters/local_config.py`) | Apontar para um servidor próprio; imitar a caixa do código                                               | Digita um código e confirma com a passkey          | Rede no script elevado, emissão e validade de códigos, e um endereço confiável         |
| Administrador compara duas impressões       | Só quem acha outra entrada com a mesma impressão                                                  | Mostrar uma impressão falsa fora da janela                                                               | Duas sequências e um "sim", fácil de clicar sem ler | Pequeno                                                                                |
| **Código do app digitado na janela**        | Só quem acha outra entrada com o mesmo código                                                     | Negar o serviço, ou convencer a pessoa a digitar um código que ele mesmo mostra                          | Lê 16 caracteres no celular e digita no PC         | Uma rota, um cálculo nos dois lados e uma janela                                       |

A escolha é a terceira opção com a comparação feita pela máquina: digitar não se faz sem ler.

## Decisão 2: passkey para as contas convidadas, numa lista fechada

As contas convidadas passam a registrar passkey e a confirmar com ela. Não há confirmação equivalente por senha.

- **Rotas abertas** a administrador e a convidado **ativo**: registro (opções e conclusão), listar, renomear e remover
  passkey, e as duas de confirmação (`/step-up/options` e `/step-up/complete`).
- **Ações que o convidado confirma com passkey**, numa lista fechada ao lado de `GuestStepUpActions`:
  `devices.pc-unlock`, `devices.pc-files`, `identity.passkey-remove` e `identity.qr-login-approve`. A segunda abre a
  troca de arquivos com o PC que a própria conta pareou e pede também a permissão `pc:files`. A última é obrigatória:
  com uma passkey na conta, aprovar a entrada por QR passa a pedir essa confirmação
  (`Features/QrLogin/DecideQrLogin.cs`), e sem ela o convidado perderia o QR.
- **Recusa em dois pontos.** Para o convidado, `/step-up/options` e `/step-up/complete` recusam ação fora da lista, e a
  política continua exigindo administrador para as demais.
- **Continuam fechadas:** `identity.guest-invite`, `identity.permissions-change`, `identity.system-settings-change`,
  `identity.password-change`, `identity.factor-manage`, `identity.password-recovery`, `tv.bind-agent`, `tv.siri-token`,
  `devices.pc-power` e `devices.agent-maintenance`. O que o convidado faz hoje nessas áreas sem confirmação não muda.
- **Dono continua sendo quem pareou.** `UnlockApprovalHandler` troca a recusa por papel por: conta ativa, permissão do
  módulo do PC (`AccessPermissions.PcModule`) para o convidado e `PairedBy` igual à conta. Administrador que não pareou
  o PC segue recebendo 404. O rótulo de auditoria "a conta não é de administrador" é corrigido.
- **Perda da única passkey.** A conta registra outra com a senha (o registro já não pede confirmação,
  `BeginPasskeyRegistrationHandler.cs`), confirma com a nova e remove a perdida. Sem a senha, usa o código de
  recuperação ou o e-mail, como hoje (`Features/PasswordRecovery`). Não depende do administrador. A última passkey
  continua impossível de remover.

## Riscos que ficam

- **PC já comprometido ao ligar.** Sem assinatura de código, o que roda na primeira elevação vem de uma pasta que o
  usuário grava. Um programa que já roda como o usuário pode trocar o script antes do pedido do UAC e, aprovado o
  pedido, é administrador: nenhuma trava do PC resiste a isso. Com a trava desligada, ele também pode clicar no "Sim"
  do UAC pela ponte (risco aceito no ADR 0036). **A trava só protege um PC limpo no momento em que foi ligada.**
- **Elevação iniciada por outro.** A cópia em `%ProgramFiles%` não impede um programa de pedir elevação para outro
  script; o aviso do UAC mostra o PowerShell nos dois casos.
- **Código falso.** Um programa pode mostrar no PC um código e pedir que a pessoa o digite. A janela manda usar o
  código do celular; o app aberto no navegador do mesmo PC não é uma segunda fonte.
- **A passkey vale a senha.** Quem tem a sessão e a senha registra uma passkey nova e aprova. Já é assim para o
  administrador, e passa a ser para o convidado.
- **API comprometida.** Ela assina provas (ADR 0041). Também pode mostrar no app o código de outra chave.
- **Chave vazada.** Trocar no servidor não basta: cada PC confia na antiga até ser atualizado.
- **Um pareamento por PC.** O arquivo guarda um identificador. Em um PC com vários usuários do Windows, cada um com o
  agente, só o PC pareado que ligou a trava consegue aprovação; as provas dos outros são recusadas. Isso contraria a
  independência entre contas nesse caso e fica para outra decisão.

## Alternativas rejeitadas

- **Arquivo assinado fora do ar:** não serve a quem instala sem falar com o operador, e não há chave pública
  embutida hoje.
- **Passo elevado busca na API:** precisa de um endereço confiável, que é o mesmo problema num valor diferente.
- **Comparar duas impressões com "sim" ou "não":** a resposta automática anula a conferência.
- **Código como argumento, ou lido de um arquivo do agente:** quem o escolhe escolhe os valores.
- **O serviço como `SYSTEM` buscar os valores na API:** põe credencial de rede no processo com mais poder (ADR 0025).
- **Convidado confirma a liberação com a senha:** a senha pode estar salva no mesmo celular e não prova nada além da
  sessão que a trava quer conferir.
- **Convidado confirma com TOTP:** é digitável em uma página falsa e exigiria um segundo caminho de confirmação.
- **Abrir as políticas de confirmação inteiras ao convidado:** daria convite, permissões e manutenção.

## Fatias de implementação

Cada uma com até 300 linhas fora os testes. Caminhos curtos: `Devices/` é
`apps/api/src/Modules/Devices/UniOver.Modules.Devices/`, `Identity/` é o equivalente do Identity, `agent/` é
`apps/agent/` e `web/` é `apps/web/src/app/`.

| #   | Fatia                                                      | Arquivos                                                                                                                                                   | Teste que prova                                                                                                                                                                       |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Código e rotas dos candidatos (dono e agente)              | `Devices/Features/UnlockApproval/UnlockTrust.cs` (novo), `UnlockSigningKeys.cs`, `Devices/DevicesModule.cs`, cliente gerado da web                          | `apps/api/tests/UniOver.Modules.Devices.Tests/UnlockApproval`: vetor fixo do código; quem não pareou, administrador incluído, recebe 404                                               |
| 2   | Janela, conferência e ações de ligar e desligar            | `agent/tools/unlock-trust.ps1` (novo), `agent/tools/install-desktop.ps1`                                                                                    | `agent/tests/test_unlock_trust_step.py`: mesmo vetor da fatia 1; chave ou identificador trocado não grava; não há parâmetro para o código                                              |
| 3   | Scripts protegidos e janela na primeira instalação         | `agent/tools/install-presence.ps1`, `install-desktop.ps1`, `install-windows.ps1`                                                                            | `agent/tests/test_install_desktop_script.py`: os scripts vão para a pasta protegida; "Agora não" instala o serviço sem `unlock.json`                                                   |
| 4   | Agente: ligar, desligar e avisar quando precisa refazer    | `agent/src/uniover_agent/composition/secure_desktop.py`, cliente HTTP dos candidatos, comando e item da bandeja                                             | `agent/tests/test_unlock_composition.py`: eleva a cópia protegida; arquivo com identificador ou chaves antigas gera o aviso                                                            |
| 5   | Identity: passkey do convidado em lista fechada            | `UniOver.BuildingBlocks.Web/Authentication/StepUp/StepUp.cs`, `Identity/IdentityModule.cs`, `Security/StepUpAuthorization.cs`, rotas de passkey e confirmação | `apps/api/tests/UniOver.Modules.Identity.Tests/Passkeys`: convidado registra e confirma as três ações; cada ação fechada é recusada; convidado pausado é recusado; QR segue funcionando |
| 6   | Devices: aprovação para o convidado dono                   | `Devices/Features/UnlockApproval/UnlockApproval.cs`, `web/modules/settings/audit-labels.ts`                                                                 | `UnlockApproval`: convidado aprova o próprio PC; sem permissão ou em PC alheio, recusado                                                                                               |
| 7   | Web: passkeys do convidado e confirmação com passkey       | `web/modules/settings/security-section.ts`, `web/core/auth/step-up/`                                                                                        | Specs vizinhas: convidado vê as passkeys; ação da lista abre a passkey; `devices.pair-self` segue com senha; `devices.pc-unlock` tem nome próprio                                      |
| 8   | Web: cartão do código para ligar ou atualizar a trava      | `web/modules/devices/`                                                                                                                                     | Spec do cartão: sem passkey não mostra o código; com passkey mostra os quatro grupos                                                                                                   |
| 9   | Web: botão que pede a aprovação (não existe nenhum hoje)   | `web/modules/devices/`                                                                                                                                     | Spec: chama `unlock-approval`, abre a confirmação e mostra quantas conexões abriram                                                                                                    |

A fatia 1 vem antes das fatias 2, 4 e 8; a 3 antes da 4; a 5 antes das fatias 6 e 7.

## O que falta conferir num PC real (hipóteses)

- **O PowerShell oculto e elevado consegue mostrar a janela.** Conferir, num PowerShell comum:
  `Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-STA','-Command',"Add-Type -A System.Windows.Forms; [Windows.Forms.MessageBox]::Show('ok')"`.
- **Um programa sem elevação não digita na janela elevada (UIPI).** Com a janela aberta e em foco, num PowerShell
  comum: `(New-Object -ComObject WScript.Shell).SendKeys('x')`; o campo deve continuar vazio.
- **Instalação elevada, reinício do serviço e ajudante na sessão do console** (já pendente na issue): rodar a fatia 2
  e conferir `%ProgramData%\UniOver\desktop\logs\desktop-helper.log`.
