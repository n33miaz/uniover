# 0047. O app controla a TV pelo próprio celular

- **Status:** Aceito (desligamento agendado tratado em 0048)
- **Data:** 23/12/2026

## Contexto

Todo comando da TV passa pela API e pelo agente no PC (ADR 0007) ou pelo canal direto até ele. O app Android e a TV
costumam estar na mesma rede, então o celular pode falar com a TV sem PC. As telas são as do site, que o app abre como
página principal: a mesma versão atende o navegador, o app novo e o app que ainda não foi atualizado.

## Decisão

1. **Um só código de tela.** O site continua sendo a única interface. O app acrescenta o plugin `UniOverTv`, e o site
   descobre por `info()` as famílias de TV e os recursos que a versão instalada tem.
2. **Escolha de transporte, sem perguntar à pessoa.** `TvTransport` manda cada comando por um só caminho: o celular,
   quando a TV foi pareada nele e responde agora; senão, o agente. O comando só muda de caminho quando o celular afirma
   que nada foi enviado. Um envio incerto não se repete, e o botão de desligar é apertado no máximo uma vez.
3. **Ponte estreita.** A página fala por identificadores opacos e listas fechadas (teclas, esquemas de link, telas de
   configuração). O plugin não recebe nem devolve endereço, porta, chave ou bytes. Ele atende só a origem do site, fala
   só com aparelhos da rede privada em que o celular está e aplica os próprios limites de procura, pareamento e teclas.
4. **Pareamento novo por aparelho.** O celular tem identidade própria, criada nele e guardada no Android Keystore. O
   certificado que o código da tela confirma no pareamento é o que vale para aquela TV; com outro, a pessoa pareia de
   novo.
5. **A TV pareada no celular é da conta e do aparelho.** Se ela já existe na conta por um PC, a pessoa faz a ligação ao
   parear. O nome sozinho nunca junta duas TVs. Quando a conta deixa de ver a TV ligada, o app a esquece no próximo
   contato com o servidor.
6. **Uma interface por família.** `TvFamily` reúne procurar, parear, abrir e comandar. A primeira família é a Android TV
   (Remote v2). As outras entram cada uma no próprio pacote, sem mudar a ponte nem o site.

## Consequências

- Com o PC desligado, o controle funciona no app para a TV pareada no celular. Limpeza, TV Livre e lista de apps da
  Android TV continuam sendo do agente, e a tela diz o motivo quando ele não está.
- Enquanto o celular leva a TV, a página não pede ao agente que aqueça a sessão nem avisa os toques. O aviso de presença
  só sai antes de um pedido que só o agente atende.
- Os comandos do celular não entram na auditoria da API. O app conta quantos foram no dia, sem o conteúdo.
- O app passa a pedir a permissão de rede local no Android 17, ao conectar uma TV ou abrir o controle dela.
- Desinstalar o app apaga a identidade do celular: é preciso parear de novo. A TV pode manter o celular na lista dela
  até alguém o tirar lá.
- Uma mudança no plugin exige um APK novo; uma mudança só de tela chega pelo deploy do site.

## Alternativas consideradas

- **Reaproveitar a identidade do PC no celular:** uma chave passaria pela rede e pela página, e os dois aparelhos seriam
  um só para a TV.
- **Telas nativas para a TV:** duas interfaces para manter e um APK novo a cada ajuste.
- **Expor à página um socket genérico:** menos código nativo, mas o site passaria a lidar com endereços e protocolos.
- **Perguntar à pessoa por onde mandar:** ela não tem como saber qual caminho está de pé, e o app sabe.

## Atualização (24/12/2026)

- **Famílias:** o app controla Android TV (código na tela), Samsung (a pessoa escolhe "Permitir" na TV) e Roku (sem nada a
  aceitar), cada uma no próprio pacote.
- **ADB:** é um acréscimo da Android TV já pareada, não uma família nem uma segunda TV. Traz a lista de apps, as telas de
  configuração, o volume que a TV não conta e a volta do serviço de controle parado. A pessoa pede primeiro, a TV mostra o
  aviso dela, e só saem comandos fixos.
- **Lista no aparelho:** o site guarda, por conta, a última lista de TVs do servidor. Depois da primeira abertura, com a
  conta conectada, o controle abre sem internet e comanda a TV pareada no celular.
- **Ainda do agente:** limpeza, TV Livre e a lista de apps de uma TV ligada à conta. Numa TV só do
  celular, os apps vêm dela mesma; na Android TV, com o ADB aceito.
- **TV do celular na conta:** com internet, a TV pareada só no celular entra na conta em segundo plano, para os outros
  celulares e as pessoas com acesso a verem. O app entrega só um hash do id da conta e da identidade que a própria TV tem
  (certificado na Android TV, id do aparelho na Samsung, número de série na Roku), igual em todo celular da conta e
  diferente em cada conta. Quando a conta já tem a TV, a pessoa responde uma vez se é a mesma. Outro celular pareia com a
  TV que já está na conta, sem criar outra; num navegador ela só diz onde funciona. Os comandos continuam indo do celular à
  TV, nunca pelo servidor. Sem identidade, ou num app anterior, a TV segue só no celular.
- **Desligamento agendado:** com o agente offline, ou numa TV sem computador, quem o guarda é o celular (ADR 0048).
