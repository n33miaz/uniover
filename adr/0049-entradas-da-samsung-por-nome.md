# 0049. Entradas da TV Samsung por nome

- **Status:** Proposto
- **Data:** 24/12/2026

## Contexto

O [PR 2109](https://github.com/n33miaz/uniover/pull/2109), ainda aberto, lista as entradas de Roku e Android TV pelo
nome, com um contrato só (`tv.inputs.v1`) e sem lista suposta. Na Samsung, o botão só abre o menu da TV. A meta é ver as
entradas pelo nome, saber qual está na tela e trocar com um toque, pelo site e pelo app do celular, com o PC desligado.

Cada afirmação sobre fora do repositório leva uma marca:

- **[oficial]:** documento ou código publicado pela Samsung ou pelo SmartThings.
- **[relato]:** código, medição ou texto de terceiros. Vale para os aparelhos deles, não para todos.
- **[sem prova]:** ninguém mostrou; precisa de teste antes de o código depender disso.

As páginas oficiais do SmartThings e os PDFs da Samsung foram lidos por trechos de busca, porque a rede em que este
registro foi escrito não os abre. Preço, limite e prazo precisam ser relidos na página antes de qualquer contratação.

### O que já se sabia, conferido de novo

| Ponto | Resultado |
|---|---|
| O canal de teclas (8001 e 8002) não responde sobre entradas | Certo para o canal de controle remoto. **Incompleto para a TV:** nas mesmas portas, TVs recentes têm outro canal, `com.samsung.tv.mobilebff`, que lista as entradas **[relato]** [1] |
| `KEY_HDMI1` a `KEY_HDMI4` não fazem nada em modelos recentes | Confirmado em mais de um projeto; `KEY_HDMI` só passa de uma para outra em alguns modelos **[relato]** [2] |
| O UPnP não tem serviço de entradas | Não achamos fonte que o contradiga, nem documento oficial que o afirme **[sem prova]** |
| O comando de entradas por IP exige um token só de parceiros | O PDF de 2023 diz isso **[oficial]** [3]. Na prática, vários projetos recebem o token da própria TV, depois de "Permitir" na tela **[relato]** [4] |
| O SmartThings lista e troca as entradas | Confirmado no formato e no código de dois projetos **[relato]** [5][6]. **Mudou:** desde 04/11/2026 a API exige um plano pago **[oficial]** [7] |

## Opções

### A. Só o menu da TV (hoje)

`KEY_SOURCE` abre o menu e a pessoa anda por ele. Funciona sempre e não custa nada, mas não dá nome nem entrada atual.

### B. Sequência de teclas pelo menu

Um projeto publica receitas como `KEY_SOURCE`, `KEY_LEFT` três vezes, `KEY_RIGHT` e `KEY_ENTER`, **diferentes para 2017 e
2019** **[relato]** [8]. É frágil: depende do ano, de onde o foco começa, de quantas entradas há, da ordem delas e do tempo
entre teclas; e nada responde se deu certo. Um erro abre outra coisa na TV. Também não traz a lista: os nomes seriam
supostos, o que o contrato proíbe.

### C. O canal local da própria TV

O canal `com.samsung.tv.mobilebff`, nas portas que o app já usa, responde **[relato]** [1]:

- `get.extsources`: lista de `sourceId` (`s/source.layer.hdmi@HDMI3`), `title` (o nome que a TV mostra) e `currentSource`;
- `launch.extsource` com o `sourceId`: troca a entrada. Numa TV de 2024, ida e volta em até 0,7 s cada.

Não usa conta, nuvem, mensalidade nem servidor. Os limites conhecidos:

- **Não é documentado.** Uma atualização da TV pode tirá-lo.
- **Não vale para todo modelo.** Há medições da lista em aparelhos de 2023 e 2024. Num de 2023 ela veio vazia; ali, abrir o
  ladrilho da entrada (`get.apptiles` e `launch.app`) trocou **[relato]** [9]. Outros anos: **[sem prova]**.
- **Só lista o que está conectado**, e o nome muda com o aparelho ligado. Por isso o id é o conector, nunca o título.
- **AV e antena:** `TV` aparece nos exemplos; AV, não **[sem prova]**.
- **Só na rede da TV.** Pelo PC ligado ou pelo app do celular. O site num navegador, com o PC desligado, não a alcança.

Ao lado dele há o controle por IP (1516, ou 1515 até 2019): a pessoa liga "IP Remote" nos ajustes da TV e aceita um
aviso. Ele diz a entrada atual, mas **não tem lista**, e a troca não existe em parte dos modelos **[relato]** [4]. Fica fora.

### D. SmartThings com OAuth, chamado pela API

É a única opção que atende o navegador com o PC desligado. Para uma TV ligada a uma conta **[relato]** [5][6]:

- `samsungvd.mediaInputSource`: `supportedInputSourcesMap` (`id` e `name`, como `HDMI1` e o nome do aparelho),
  `inputSource` e `setInputSource`;
- `mediaInputSource`: `supportedInputSources` (só ids), `inputSource` e `setInputSource`. Serve quando falta a primeira. A
  antena é `dtv` numa e `digitalTv` na outra.

O que mudou é o custo e o alcance **[oficial]** [7][10], salvo onde marcado:

| Plano | Para quem | Limite | Preço |
|---|---|---|---|
| Developer | Pessoa, para uso próprio: "personal household locations only" | 100 mil chamadas por mês e **10 instalações** | US$ 4,99 por mês, só em alguns países. A lista divulgada tem nove, sem o Brasil **[relato]** [11] |
| Business | Empresa ou parceiro que atende outras pessoas | A partir de 1 milhão de chamadas por mês | Por uso, sem valor publicado |

Cada pessoa que liga a conta é uma instalação. Um site aberto a outras contas não cabe no plano Developer, pelo número e
pela finalidade. Sem plano desde 15/12/2026, o acesso do app pode ser limitado, pausado ou encerrado **[oficial]** [10].

### E. SmartThings com token pessoal

Cada pessoa criaria um token e o colaria no site. Desde 30/12/2024 ele **vale 24 horas** **[oficial]** [12]: seria preciso
colar outro todo dia. O próprio SmartThings manda usar OAuth para acesso contínuo. Um token mais longo foi anunciado para
quem paga o plano Developer, sem data que tenhamos confirmado **[relato]** [13]. Descartada.

## Decisão

1. **Usar o canal local da TV (opção C)** no agente e no app Android, atrás do contrato do 2109, sem mensagem nova.
2. **Não construir o SmartThings agora.** O desenho abaixo fica pronto. Ele só começa com as três condições: a opção C no
   ar e pessoas pedindo a troca pelo navegador com o PC desligado; um plano que permita atender outras contas, com o preço
   conhecido e aceito pelo dono; e uma TV real que confirme os pontos **[sem prova]**.
3. **Manter o menu da TV (opção A)** sempre que nenhuma lista chegar.
4. **Nunca usar** sequência de teclas, lista suposta nem token pessoal.

Com isso, a meta é atendida pelo app do celular sozinho e pelo site com o PC ligado. **O navegador com o PC desligado
continua sem as entradas**, e isso é uma escolha: hoje custaria uma mensalidade para cobrir poucas contas.

### Como a opção C entra no contrato do 2109

- **Id:** o contrato aceita só `[A-Za-z0-9._:/$-]`, e o `sourceId` tem `@`. O id é o que vem depois dele (`HDMI3`, `TV`),
  sem o sufixo que alguns modelos põem depois de `/`. O `sourceId` inteiro fica só no driver.
- **Campos:** `HDMI<n>` é `hdmi` com número; `TV` é `antenna`; `AV` é `av`; o resto é `other`. O nome é cortado em 60
  caracteres, só vai para a tela e nunca para o registro.
- **Troca:** o driver relê a lista, recusa o id que não está nela, manda uma vez e só confirma sucesso quando a TV aponta a
  entrada nova. Um "ok" sem mudança vira erro, e o envio não se repete.
- **Segurança:** só com a TV já pareada, na conexão que confere o certificado dela, como nas teclas. O canal só recebe as
  duas mensagens acima, de uma lista fechada.
- **Capacidade:** o agente declara `tv.inputs.v1`, e o app o recurso `inputs`, só para a TV que já respondeu uma lista com
  itens. Lista vazia, recusa ou silêncio deixam o botão como está.

### Desenho guardado para o SmartThings

**Criar o app**, uma vez, pelo dono da instalação:

1. Entrar com a conta Samsung no Developer Center e escolher o plano; sem ele o registro é recusado **[oficial]** [10][14].
2. Registrar em "Service Integrations", ou com `smartthings smartapps:create` (o antigo `apps:create` saiu na versão 3 da
   CLI). O tipo é "API Access" **[oficial]** [14].
3. Escopos: `r:devices:*` (ler) e `x:devices:*` (mandar comando). Sem `w:devices`, que serve para renomear ou apagar, e sem
   locais, cenas ou regras **[oficial]** [14].
4. Endereço de retorno: `https://<site>/tv/smartthings/retorno`, idêntico ao do pedido. A CLI aceita até 10, só HTTPS (ou
   `localhost`) **[oficial]** [14].
5. Página de privacidade em HTTPS, obrigatória no plano Business **[oficial]** [14].
6. Guardar o Client ID e o Client Secret, mostrados uma vez, no ambiente do servidor.

**Revisão:** não achamos exigência de revisão ou certificação para esse tipo de app, nem documento que a dispense **[sem
prova]**. A documentação antiga fala em até 500 usuários e um formulário para mais; os planos novos falam em instalações.
Perguntar ao SmartThings antes de contratar.

**Tokens:**

- O de acesso dura cerca de 24 horas (`expires_in` típico de 86399 s). O de renovação dura 30 dias, serve uma vez, e cada
  uso devolve um par novo **[oficial]** [15].
- A API renova sob uma trava por ligação e grava o par novo antes de usá-lo. Uma rotina diária renova o que tem mais de 20
  dias. Se a resposta se perder, a pessoa liga de novo.
- O par fica só no servidor, cifrado com AES-256-GCM como o segredo TOTP (`TotpSecretProtector`), com chave própria de 32
  bytes no ambiente e o id da conta e da ligação como dado associado. Nunca vai para a página, o app, o agente ou o registro.

**Ligar a conta:** a API cria um `state` aleatório, de uso único, por 10 minutos e preso à conta. O retorno é uma rota do
site, e não da API, porque o cookie `SameSite=Strict` não acompanha a volta de outro site. A página, já com a sessão, limpa
o endereço e entrega o código à API, que confere se o `state` é daquela conta. No app Android, falta provar que a volta
do login cai na mesma tela **[sem prova]**.

**Juntar as duas TVs:** não achamos um identificador que os dois lados deem. O SmartThings dá o próprio `deviceId`, o nome
e o modelo; a TV, na rede, dá outro id, e o servidor guarda dela só um hash (ADR 0047). Que o id local e o `deviceId`
coincidam é **[sem prova]**. Então a pessoa escolhe, uma vez, e a API guarda o `deviceId`:

| TVs no SmartThings (`oic.d.tv`) | O que acontece |
|---|---|
| Nenhuma | A tela diz que a TV precisa estar no app SmartThings, no local escolhido ao autorizar. Nada é gravado |
| Uma | Aparece com nome e modelo, e a pessoa confirma. Nunca é ligada sozinha |
| Duas ou mais | A pessoa escolhe. O modelo igual só ordena a lista: ele e o nome nunca juntam duas TVs |

Cada pessoa liga a própria conta, e a ligação vale só para ela: quem recebeu a TV compartilhada não usa a do dono.

**Caminho de cada pedido:** o celular, se lista; senão a API. Nela, o agente conectado com `tv.inputs.v1`; senão a ligação
da pessoa. As rotas são as duas do 2109 (`/tv/inputs/refresh` e `/tv/inputs/select`), e a API soma `tv.inputs.v1` às
capacidades daquela TV só para quem ligou. Um envio incerto não troca de caminho. Volume e as outras teclas continuam no
canal local. Como um "ok" da nuvem não prova a troca, a API relê `inputSource` antes de confirmar.

**Consumo (conta, não medição):** 10 contas abrindo a lista 20 vezes por dia, com 3 chamadas cada, dão 18 mil por mês. O
teto é o das 10 instalações, não o das chamadas. A documentação se contradiz no limite por aparelho (12 ou 120 comandos por
minuto) **[oficial]** [16]: usar 12.

**Desligar a conta:** a API pede ao SmartThings para remover a instalação e, com ou sem resposta, apaga os tokens e o
`deviceId` na hora. Remover a instalação revoga os tokens **[oficial]** [17]. Que o app consiga removê-la só com os dois
escopos é **[sem prova]**; se falhar, a tela ensina a remover no app SmartThings. Excluir a conta do site faz o mesmo.

**O que sai para fora:** Client ID, escopos, código e tokens; o `deviceId` da TV e o id da entrada escolhida; e o endereço
do servidor. Não saem nome, e-mail nem id da conta do site. **O que chega:** `r:devices:*` lê todos os aparelhos do local
autorizado. A API usa só as TVs e descarta o resto sem guardar nem registrar.

**Privacidade:** o site não tem hoje uma página de privacidade. Ela é condição desta parte e precisa dizer: que a ligação é
opcional; o que sai, o que chega e o que é guardado, como na lista acima; para que serve; que o SmartThings recebe a hora e
o comando de cada troca; por quanto tempo fica; e como desligar, aqui e no app SmartThings.

## O que funciona sem isto

Tudo o que funciona hoje. Sem o canal na TV, com agente ou app antigo, ou sem o SmartThings configurado, o botão continua
"Menu de entradas da TV" e manda `KEY_SOURCE`. Sem Client ID, segredo ou chave de cifra, a API não oferece a ligação, não
chama nada fora e a tela não mostra o convite: nem erro, nem botão vazio. Token vencido, plano encerrado ou nuvem fora do ar
levam à folha do 2109, que oferece o menu da TV.

## Entrega

Depois do 2109, uma por vez, cada uma com menos de 600 linhas fora dos testes:

| PR | Área | Testes, com respostas gravadas |
|---|---|---|
| 1. `feat(agent): list samsung inputs` | `apps/agent` | Lista, `sourceId` com sufixo, lista vazia, recusa, silêncio, "ok" sem troca, id fora da lista, certificado diferente |
| 2. `feat(mobile): list samsung inputs` | `apps/mobile` | Os mesmos arquivos de resposta, no `FakeSamsungTv`; agente e celular dão os mesmos ids |
| 3. `feat(tv): open samsung input tiles` | `apps/agent`, `apps/mobile` | Lista vazia com ladrilhos, ladrilho de app com nome de entrada. Só se uma TV real precisar |

O PR 1 começa gravando a resposta de uma TV real, só com a leitura, e tirando dela nomes e identificadores. Sem essa
gravação, ele usa o formato publicado [1] e diz isso no texto.

Só depois das condições da decisão 2:

| PR | Área | Testes, com respostas gravadas |
|---|---|---|
| 4. `feat(tv): store smartthings links` | API: tabela, cifra, opções | Cifra presa à conta, chave ausente, exclusão da conta |
| 5. `feat(tv): link a smartthings account` | API: OAuth, renovação, desligar | `state` de outra conta, usado e vencido; renovação dupla; revogação recusada |
| 6. `feat(tv): read inputs from smartthings` | API: escolha da TV, lista e troca | Zero, uma e duas TVs; as duas capacidades; 401, 403, 429; "ok" sem troca |
| 7. `feat(web): link smartthings` | Web: ligação e privacidade | Ligar, escolher, desligar, recusa no login, não configurado |

## Consequências

- **Melhora:** nome, entrada atual e troca com um toque nas Samsung que têm o canal, sem conta nem custo.
- **Piora:** passa a existir código sobre um canal não documentado, em dois lugares (Python e Java).
- **Obrigatório:** nenhuma tela promete a lista na Samsung; ela aparece quando a TV responde.
- **Custo se estiver errada:** se o canal sumir ou servir a poucos modelos, perdem-se os PRs 1 e 2, e o botão volta ao menu,
  sem migração nem dado guardado. Se o SmartThings fizer falta antes, o contrato já o aceita e o atraso é de quatro PRs.
  O erro inverso custaria mais: mensalidade, tokens de terceiros para guardar e um limite de 10 contas.

## Alternativas consideradas

- **SmartThings primeiro:** cobre o navegador sem PC, mas é pago, limitado e restrito por país. Adiado, não recusado.
- **Um app do SmartThings por pessoa, com o plano dela:** é o que o Home Assistant passou a fazer **[relato]** [6]. Pede a
  cada pessoa uma assinatura e um token para trocar de entrada. Recusado.
- **Controle por IP, teclas em sequência e token pessoal:** ver as opções C, B e E.

## Fontes

Consultadas em 24/12/2026.

1. [Canal local, código e medições](https://github.com/TheFab21/ha-samsungtv-smart/blob/84b924c8d7889756a03d94c7c58dfdc08d6e7832/custom_components/samsungtv_smart/api/mobilebff.py)
2. [Teclas HDMI sem efeito](https://github.com/tavicu/homebridge-samsung-tizen/issues/167) e
   [outro relato](https://github.com/jaruba/ha-samsungtv-tizen/issues/4)
3. [IP Command List 2023](https://image-us.samsung.com/SamsungUS/samsungbusiness/resources/pdfs/ip-command-list/IP-Command-List_2023.pdf)
4. [Controle por IP, referência de terceiros](https://github.com/TheFab21/ha-samsungtv-smart/blob/84b924c8d7889756a03d94c7c58dfdc08d6e7832/IP_Control_Protocol_Reference.md)
5. [`smartthings.py` do `ha-samsungtv-smart`](https://github.com/ollo69/ha-samsungtv-smart/blob/0fd29c456effd9619794b01a441e2fac4c6e7999/custom_components/samsungtv_smart/api/smartthings.py)
6. [Integração `smartthings` do Home Assistant](https://github.com/home-assistant/core/tree/fbfbe487f2be7b3f57ee56e292c9a76cefd2f2d3/homeassistant/components/smartthings)
   e a [documentação dela](https://www.home-assistant.io/integrations/smartthings/)
7. [Planos da API do SmartThings](https://developer.smartthings.com/smartthingsapi)
8. [Sequências de teclas por ano](https://github.com/ollo69/ha-samsungtv-smart/blob/0fd29c456effd9619794b01a441e2fac4c6e7999/docs/Key_chaining.md)
9. [Lista vazia e troca pelo ladrilho](https://github.com/TheFab21/ha-samsungtv-smart/issues/413)
10. [Detalhes e prazos dos planos](https://blog.smartthings.com/smartthings-updates/smartthings-api-additional-details-for-developers-and-business-partners/)
11. [Países sem o plano Developer](https://community.smartthings.com/t/developer-plan-not-available-in-some-countries-users-have-no-way-to-keep-their-devices-connected/314641)
12. [Autorização e token pessoal](https://developer.smartthings.com/docs/getting-started/authorization-and-permissions)
13. [Adiamento do fim dos tokens longos](https://community.smartthings.com/t/update-on-long-lived-personal-access-tokens-pats-expiration-delayed-new-features-coming/314618)
14. [Registro do app](https://developer.smartthings.com/docs/service-integrations/app-setup) e
    [CLI oficial](https://github.com/SmartThingsCommunity/smartthings-cli/tree/27581cf266026bfa3dc6fd2ef0fe40db13a875e8/src/lib/command/util)
15. [Tokens](https://developer.smartthings.com/docs/service-integrations/token-management) e
    [fluxo de autorização](https://developer.smartthings.com/docs/service-integrations/architecture-and-auth-flow)
16. [Limites](https://developer.smartthings.com/docs/getting-started/rate-limits) e
    [visão geral da API](https://developer.smartthings.com/docs/service-integrations/api-overview)
17. [Ciclo de vida da instalação](https://developer.smartthings.com/docs/connected-services/lifecycles)
