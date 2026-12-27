# 0059. Aspirador pelo agente, com a chave selada até o PC

- **Status:** Proposto
- **Data:** 27/12/2026

## Contexto

O app Android já controla um robô aspirador da rede de casa, e só o celular de quem o conectou tem a chave dele, no cofre do app
(`apps/mobile/android/app/src/main/java/br/uniover/app/vacuum/`). Fora de casa, num iPhone e para a família não há caminho. O PC está
na rede do robô e já recebe comandos pela API ([0007](0007-agente-por-websocket.md)): falta dar a chave a ele, e a API não pode lê-la.

O que o código diz hoje e pesa na escolha:

- O canal direto ([0021](0021-controle-e-tela-do-pc-em-devices.md)) é um WebRTC aberto **pela página**, e as impressões
  digitais dos dois lados passam pela API. O app nativo não fala WebRTC, e o agente não escuta nenhuma porta TCP.
- O app abre o site como página principal. O que a página vê, quem controla o servidor também vê.
- O cofre do agente (`adapters/secret_store_keyring.py`) é o Cofre de Credenciais da conta do Windows. Ele não lista o que guarda, e
  programas da mesma conta o alcançam ([0045](0045-fronteira-da-aprovacao-no-pc.md)).

Os pedidos, com arquivos e testes, estão em [`docs/plans/robot-vacuum-family.md`](../docs/plans/robot-vacuum-family.md).

## Decisão

1. **A chave vai pela API, selada para uma chave que o PC cria só para aquela entrega.** O agente gera um par P-256 em memória, que
   vale 5 minutos e uma entrega. O plugin do app sela a chave do robô para ele (ECDH com um par próprio e descartável, HKDF-SHA256,
   AES-256-GCM) e devolve à página só o envelope. O PC, o robô, a entrega e a chave pública entram como dados autenticados: o envelope
   não serve para outro PC nem outra vez.
2. **A pessoa confere o PC digitando no celular um código que o PC mostra.** São 16 caracteres, os primeiros 80 bits do SHA-256 desses
   mesmos dados, no alfabeto do [0042](0042-origem-da-trava-e-passkey-das-contas-convidadas.md). O campo fica numa janela nativa do app,
   não na página, e o plugin só sela se o código calculado por ele for igual. Se o servidor trocar a chave pública, o código não bate.
   Cinco erros encerram a entrega.
3. **O PC prova a chave antes de guardá-la,** com uma leitura do robô e nenhum comando. Sem resposta, ou com outra chave, nada é
   guardado. No cofre ficam a chave, o id do robô no fabricante, o produto, a versão e o endereço. A API conhece o robô por um id
   próprio, o nome que a pessoa deu e o resumo por conta que o plugin já calcula (`accountHash`).
4. **A chave não aparece em nada:** resposta, log, trilha, diagnóstico ou erro. Os esquemas das mensagens são fechados e não têm campo
   para ela nem para o id do fabricante, e o valor entra na lista que o agente tira do registro antes de enviá-lo. O acesso do projeto no
   fabricante não sai do app: nenhuma mensagem o leva.
5. **Só quem tem o robô o dá, e só a um PC que a própria conta pareou.** Um PC recebido de outra pessoa responde como um que não existe.
   Quem tem o robô vê quais PCs têm a chave, desde quando, e a tira de cada um.
6. **Tirar vale na hora na API e apaga no PC quando ele ouvir.** A cada `hello`, e a cada mudança, a API manda a lista completa dos robôs
   que aquele PC pode guardar, e o agente apaga os outros. Até o PC confirmar, a tela diz "Será apagada quando o PC ligar".

   | O que acontece | API | PC |
   |---|---|---|
   | Robô pareado de novo no fabricante | Mostra "A chave mudou" | A chave antiga é recusada uma vez e não é tentada de novo naquele endereço. O dono conecta no celular e a dá outra vez |
   | PC removido, ou trocado por outro pareamento | Apaga o vínculo; não o passa ao novo | Apaga ao ouvir que a credencial foi recusada, ou ao iniciar com outro identificador |
   | Conta de quem tem o robô removida | Apaga robôs e vínculos | Apaga na próxima lista, ou como acima |
   | Conta pausada | Nada muda, como no [0058](0058-familia-e-convidados.md) | Nada |

7. **O caminho é escolhido antes do comando, e um comando usa um caminho só.** O PC desligado é respondido na hora.

   | Quem e onde | Caminho | PC desligado |
   |---|---|---|
   | Dono, no Android, em casa | Celular direto ao robô | Funciona |
   | Dono, fora de casa, no iPhone ou no navegador | API e PC | "O PC está desligado" |
   | Família e convidado, em qualquer lugar | API e PC | "O PC está desligado" |

8. **`uncertain` é uma resposta própria, e nada é repetido sozinho.** Ela vale quando o robô não confirmou, quando o PC não respondeu no
   prazo e quando a conexão do PC caiu com o comando em curso. Neste último caso o gateway responde `agent_offline`, o mesmo de quando
   nada saiu (`AgentGateway.RequestAsync`). Por isso o módulo olha a presença antes de enviar: sem conexão, nada sai e a resposta é
   `agent_offline`; depois do envio, `agent_offline` vira `uncertain`.
9. **A família recebe os `controls` que o robô oferece e o `until`,** pelo `IFamilyAccess` do 0058, e mais nada: nem a chave, nem o id do
   fabricante, nem em que PC ele está. Quem perdeu o acesso recebe 404. Dar o robô à família não dá o PC.
10. **O agente fala com o robô por mensagens próprias, sem o `tinytuya`.** São as poucas da versão 3.3 que o app já usa, em Python, com o
    aviso da licença MIT do projeto de onde o formato veio.
11. **A primeira entrega é um robô, pelo PC, para o próprio dono:** ver o estado, limpar, pausar e mandar à base de fora de casa ou de um
    iPhone. A família vem em seguida, sem mudar o agente. O módulo `Vacuum` nasce desligado, com toda rota em 404.

## Os caminhos da chave

| | Direto ao agente, em casa | **Pela API, selada (escolhido)** | Pela API, cifrada no servidor |
|---|---|---|---|
| Servidor tomado | A página a entrega em claro ao canal, e a página é do servidor: a chave sai | A entrega não mostra a chave. Ele manda comandos enquanto o PC a tiver, e pode apagá-la do PC | A chave sai, também a já guardada |
| PC tomado | A chave sai: quem a tem comanda o robô dentro da rede até ele ser pareado de novo | Igual | Igual |
| Celular tomado, desbloqueado | Comanda o robô. O cofre não mostra a chave, e uma nova entrega pede o código da tela de um PC da conta | Igual | Igual |
| Tráfego da entrega gravado, para abrir depois | Não abre: as chaves do canal são de cada sessão | Não abre: os dois pares foram descartados | Depende da chave do servidor |
| Longe de casa | Não | Sim, com alguém diante do PC para ler o código | Sim |
| O que falta construir | WebRTC no app nativo, ou uma porta aberta no PC | Um método no plugin, uma janela no PC e três mensagens | Uma chave a mais no servidor |

## Consequências

- Com o PC ligado, o robô funciona de fora de casa, do iPhone e para a família, e nenhuma outra pessoa precisa de conta no fabricante.
- Dar a chave exige ver a tela do PC uma vez. Um PC sem tela, ou com a sessão bloqueada, não a recebe.
- **Tirar a chave não a troca.** Um PC que nunca mais liga continua com ela no cofre. Se ele foi perdido ou vendido, o robô precisa ser
  pareado de novo no app do fabricante, e a tela diz isso.
- Quem controla o servidor continua podendo mandar comandos ao robô pelo PC, como já pode com a TV e com o PC.
- Resta convencer a pessoa a digitar um código que não está na tela do PC. A janela nativa diz de onde ele vem.
- As mensagens novas e o código do agente só chegam aos PCs numa versão do agente. Antes disso a API responde que o PC precisa ser
  atualizado.
- Duas implementações da versão 3.3 passam a existir, em Java e em Python. A tabela dos produtos fica em `contracts/`, conferida por
  teste nos dois lados.
- **Desfazer:** desligar o módulo fecha as rotas e nada mais é enviado aos PCs, mas as chaves ficam nos cofres. Para apagá-las, o dono
  as tira antes de desligar.

## Alternativas consideradas

- **Um par fixo do PC, guardado no cofre:** poupa a ida e volta, mas uma entrega antiga poderia ser reapresentada depois de retirada, e
  quem tomasse o PC abriria os envelopes gravados.
- **Comparar dois códigos e tocar em "sim":** recusado pelo mesmo motivo do 0042: a resposta automática anula a conferência.
- **Digitar a chave do robô no PC:** o app não a mostra depois de conectar, e mostrá-la a levaria à tela e à área de transferência.
- **O PC buscar a chave no fabricante:** levaria ao PC o acesso do projeto, que alcança todos os aparelhos da pessoa.
- **A chave nos celulares da família:** funcionaria com o PC desligado, mas tirar uma pessoa exigiria parear o robô de novo.
- **`tinytuya` no agente:** é MIT e está em dia (1.22.0), mas o pacote de 180 kB traz a nuvem do fabricante, uma busca e um assistente que
  não usaríamos, acrescenta `colorama` ao que cada PC baixa, usa conexões bloqueantes e, por padrão, reenvia um comando sem resposta. Volta
  a ser considerado quando um robô falar 3.4 ou 3.5.
- **O comando pelo canal direto:** pouparia uma fração de segundo num robô que leva segundos, e exigiria outro escopo no canal.
- **Tentar outro PC, ou o celular, quando o primeiro não responde:** o primeiro pode ter executado.
