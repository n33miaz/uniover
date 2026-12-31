# 0039. Instalador guiado do Windows num único arquivo

- **Status:** Aceito
- **Data:** 15/12/2026

## Contexto

Instalar no Windows pede baixar um `.cmd`, que abre um script oculto e acompanha o andamento numa aba do navegador. São
três lugares para uma tarefa só, e o processo instalado aparece como PowerShell ou Script Host. O dono escolheu um
arquivo único com uma janela que explica, instala, mostra o QR e termina sozinha. O instalador baixado e o programa
instalado têm o mesmo nome, `uniover.exe`. Sem ferramenta paga e sem assinatura paga.

## Decisão

- O programa é C# com Windows Forms, compilado por `apps/windows-installer/build.ps1` com o compilador do .NET Framework
  4.x que acompanha o Windows. Nenhuma ferramenta de terceiros entra no build nem no PC.
- Ele traz dentro de si o `install-windows.ps1` e o pacote do agente do mesmo commit. A lógica de instalação continua só no
  script, que ganhou `-Package`, `-Commit` e `-NoBrowser`. A janela lê a mesma página de andamento que o navegador abriria.
- O programa se copia para `%LOCALAPPDATA%\UniOver\uniover.exe`. A tarefa de início abre `uniover.exe --run`, que sobe o
  mesmo `launcher.ps1` oculto e fica de pé com ele. O supervisor e a atualização automática não mudam.
- A presença do `uniover.exe` ao lado do lançador decide a ação da tarefa, no script e no reparo do agente. Uma instalação
  feita só pelo `.cmd`, nova ou já existente, recebe o `uniover.exe` pequeno que vem em cada versão (`apps/agent/tools`),
  conferido pelo SHA-256; o do instalador baixado nunca é trocado por ele. Se o programa sumir ou não rodar, o reparo volta
  ao Script Host e tenta o programa de novo depois de um dia.
- A desinstalação para e apaga o `uniover.exe`. Pareamento e configurações seguem a regra de antes.
- O arquivo e o SHA-256 são anexados depois que o Release fica público. Uma falha nesse passo abre o alerta de publicação e
  não segura o Release nem a atualização dos agentes.

## Consequências

- Quem já tem o UniOver atualiza por cima e mantém pareamento, início automático e configurações.
- Sem assinatura, o Windows mostra o aviso azul de fornecedor desconhecido no primeiro uso.
- Um instalador antigo instala a versão que traz; a atualização automática leva à atual em seguida.
- O `uniover.exe` não se atualiza sozinho: só um instalador novo o troca. Por isso ele faz o mínimo.
- Por alguns minutos depois de cada publicação, o Release mais novo ainda não tem o instalador.

## Alternativas consideradas

- **Inno Setup ou NSIS:** gratuitos, mas exigem uma ferramenta fixada por versão e hash, e a tela do QR seria um remendo.
- **PyInstaller:** arquivo bem maior e falsos positivos frequentes de antivírus.
- **.NET atual num arquivo só:** leva o runtime junto, dezenas de MB para uma janela.
- **Anexar antes de publicar:** o instalador estaria no Release desde o início, mas uma falha dele seguraria a versão.
