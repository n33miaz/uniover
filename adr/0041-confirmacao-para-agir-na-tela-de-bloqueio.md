# 0041. Confirmação por passkey para agir na tela de bloqueio

- **Status:** Proposto
- **Data:** 21/12/2026

## Contexto

O ADR 0036 deixa o agente digitar e capturar no desktop seguro (tela de bloqueio, UAC, Ctrl+Alt+Del) enquanto a
sessão do usuário existe. Quem tem o app e o PC pareado consegue, então, digitar a senha do Windows de longe sem
nenhuma confirmação a mais. Este ADR acrescenta uma trava opcional: com ela ligada, o ajudante só age no desktop
seguro depois de uma confirmação recente do dono, feita com a passkey dele em outro aparelho.

## Decisão

- **Trava no ajudante** (`core/pc/unlock_gate.py`). Sem autorização válida, `input` e `capture` no desktop seguro
  são recusados com `unlock_required`; `state` continua respondendo.
- **Desafio e prova pelo pipe.** `challenge` devolve um código aleatório de 32 bytes que vale só para a conexão
  que o pediu. A API, depois da passkey, assina com Ed25519 o domínio, o PC, a sessão, o código e a janela.
  `unlock` apresenta essa prova. Os dois pedidos só valem no desktop seguro e dividem o limite de `state`.
- **Chaves fixadas.** O ajudante lê `%ProgramData%\UniOver\desktop\unlock.json` (`device` e `keys`). Essa pasta só
  aceita escrita de administradores e de `SYSTEM`. Sem o arquivo, a trava fica desligada e vale o ADR 0036. Com o
  arquivo ilegível ou fora do formato, a trava fica ligada e recusa toda prova; nunca volta para a ponte sem trava.
  A resposta ao `hello` do pipe diz as chaves carregadas (`keyIds`), e só com ela o agente declara `pc.unlock.v1`.
- **Janela curta.** A API assina no máximo 120 s (`MAX_PROOF_SECONDS`). O ajudante recusa uma prova com janela
  maior em vez de encurtá-la, e a autorização nunca passa de 120 s.
- **Uma autorização, um bloqueio.** A autorização cai a cada aviso de sessão, inclusive o de bloqueio, quando o
  desktop do usuário aparece e quando a vigia dos avisos para. Qualquer um desses fecha todas as conexões. Antes
  de cada lote de entrada e de cada captura, a trava é conferida de novo na thread presa ao desktop. Se o aviso do
  bloqueio atual chegar depois da confirmação, o dono confirma outra vez.
- **Uma autorização por conexão.** O agente usa três conexões: a entrada (processo do agente), o estado e a captura
  (processo da tela). Cada uma pede o seu código, apresenta a sua prova e vence sozinha; a prova de uma não abre
  nem fecha outra, e uma conexão sem prova continua recusada. O ajudante guarda no máximo uma autorização por
  conexão que atende (`max_holders`, 4) e a descarta quando a conexão fecha.
- **Uma aprovação, uma prova por conexão.** Uma aprovação da passkey pode assinar uma prova para cada conexão do
  agente, cada uma sobre o código dela. O dono confirma uma vez para ver e digitar.
- **Rota da API, desligada por padrão.** `POST /api/v1/devices/agents/{id}/unlock-approval` só existe com
  `Modules:Devices:UnlockApproval:Enabled` ligado e uma chave de assinatura válida; sem isso, a API responde como a
  uma rota desconhecida. Só o dono que pareou aquele PC é atendido: convidado, administrador que não pareou aquele
  PC, token de agente e cookie de sessão não recebem assinatura.
- **Uma passkey, uma aprovação.** A confirmação é de uso único: conferir a ação `devices.pc-unlock` também a apaga.
  As recusas anteriores à conferência (agente fora do ar, sem a capacidade ou com outro pedido em andamento) não a
  gastam.
- **Os códigos só vêm do agente.** A API pede os códigos (`pc.unlock.request.v1`), recebe de 1 a 4, sem repetição
  (`pc.unlock.codes.v1`), assina e entrega as provas (`pc.unlock.proofs.v1`); o agente diz quais abriram
  (`pc.unlock.result.v1`). O PC assinado é o do cadastro, não o que o agente informar. As mensagens só vão para um
  agente que declara `pc.unlock.v1`, e as duas para a mesma sessão dele. As provas nunca voltam pelo HTTP.
- **Chave só para isso, com troca.** Uma chave Ed25519 própria, vinda da configuração, atual e anterior. O agente
  informa quais chaves o PC fixou (o começo do SHA-256 da chave pública) e a API assina com a atual ou, durante uma
  troca, com a anterior. Nenhuma das duas fixada: recusa.
- **Limite e auditoria.** Tentativas limitadas por pessoa e por PC. Cada aprovação e cada recusa a uma conta deixa
  uma linha com um código fixo; a da aprovação é gravada antes de as provas saírem. Códigos, provas e chaves nunca
  vão para o registro. O pedido sem conta (401) e o limite geral da rota, mais alto, param antes e não deixam linha.

## Riscos que ficam

- **Aviso de sessão atrasado.** O Windows entrega os avisos de sessão sem sincronia. Se o PC for desbloqueado e
  bloqueado de novo entre duas leituras do desktop (0,25 s), um pedido ainda passa, mas só dentro da autorização
  que já existia (até 120 s) e só para as conexões que a têm.
- **Entre a conferência e o `SendInput`.** Uma revogação ainda pode chegar entre a conferência e o envio, que
  acontecem na mesma thread, a microssegundos um do outro.
- **Mesmo usuário, mesma sessão.** Um programa do próprio usuário que conheça o segredo do pipe pode pedir um código
  e apresentar uma prova assinada para ele. Ele ainda depende da passkey do dono e da API; um aviso de sessão
  falso só consegue revogar. A autorização por conexão não é barreira contra esse programa: enquanto ela vale, ele
  pode usar a conexão do próprio agente (duplicar o pipe ou injetar código no processo).
- **Uma aprovação abre mais de uma conexão.** O ajudante não sabe quantas provas saíram de uma aprovação. A API
  precisa limitar quantos códigos assina por vez e só aceitar os que o agente pareado enviou; um código de outro
  programa incluído no pedido seria assinado junto.
- **Lugares e códigos ocupados.** Um programa do mesmo usuário pode impedir a confirmação ocupando os 8 códigos
  abertos (cada um por até 120 s) ou as conexões do ajudante: uma conexão que não envia nada segura o lugar sem
  limite de tempo. A trava continua fechada.
- **Prova apresentada tarde.** O código vale 120 s e a janela conta de quando a prova é aceita: a aprovação pode
  fazer efeito até 120 s depois e durar mais 120 s, em cada conexão.
- **API comprometida.** Quem tem a chave de assinatura da API autoriza. É o mesmo risco do ADR 0025.
- **Passkey no mesmo celular.** Uma passkey sincronizada com o celular que controla o PC vale como confirmação: o
  WebAuthn não diz à API em que aparelho ela está. A API exige a verificação do usuário (biometria ou PIN),
  mas quem tem o celular e o desbloqueio dele tem o app e a passkey.
- **A confirmação não diz qual PC.** Ela é presa à sessão do app e à ação, não a um PC: quem controla a sessão do
  dono durante a validade dela pode usá-la em outro PC do mesmo dono, uma vez só.
- **Ainda falta:** o passo do instalador que escreve `unlock.json` e o cliente do agente que pede os códigos ao
  ajudante, declara `pc.unlock.v1` e entrega as provas. Até lá, nenhum PC tem o arquivo, nenhum agente recebe o
  pedido e o comportamento é o do ADR 0036.

## Alternativas

- **Uma autorização só, que passa para a última conexão:** ver a tela tiraria a permissão de digitar, e vice-versa.
- **Uma autorização para o ajudante inteiro:** qualquer programa do mesmo usuário que conheça o segredo do pipe
  agiria sem prova própria.
- **Constante no código, como as chaves da auto-atualização:** não carrega o identificador de cada PC, e a prova
  precisa estar presa a um PC.
- **Encurtar a janela de uma prova longa em vez de recusá-la:** esconderia um erro da API e obrigaria o ajudante a
  guardar a prova usada pela janela inteira, que pode chegar a 65.535 s.
