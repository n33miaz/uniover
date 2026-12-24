# 0047. O app controla a TV pelo próprio celular

- **Status:** Proposto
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
   certificado visto na primeira sessão depois do pareamento é o que vale para aquela TV; com outro, a pessoa pareia de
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
