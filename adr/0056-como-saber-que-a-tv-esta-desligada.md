# 0056. Como saber que a TV está desligada

- **Status:** Proposto (passo 1, no app Android, implementado junto com este ADR)
- **Data:** 27/12/2026

## Contexto

Uma TV desligada costuma aparecer como uma TV que não responde. O app e o agente sabem quando não a alcançam, mas quase
nunca sabem por quê.

- **Celular (0047):** o estado vinha só da sessão aberta. Sem sessão, tudo era `unknown`: TV em standby, TV sem energia,
  serviço parado e celular fora da rede davam a mesma resposta. Na Samsung a energia era lida uma vez, ao abrir; na Roku,
  nunca.
- **Computador:** o agente já separa `off`, `standby`, `unreachable` e `unresponsive` no registro (`core/tv/presence.py`),
  com uma conferência por minuto (`relocator.py`). À API só chega `mode` quando há prova; `unreachable` vira
  `disconnected`.

Três estados se confundem e pedem respostas diferentes:

- **Standby:** a tela está apagada e a TV ainda responde. A própria TV diz.
- **Fora da rede:** standby profundo ou sem energia. **Pela rede os dois são iguais**: ninguém responde.
- **Sem resposta por outro motivo:** o celular perdeu o Wi-Fi, a TV mudou de endereço ou só o serviço dela parou.

### O que cada família diz

| Família | Em standby, respondendo | Fora da rede |
| --- | --- | --- |
| Android TV, Google TV | `RemoteStart.started = false` na porta 6466, empurrado na hora e no começo de cada sessão [1] | Silêncio. Alguns modelos saem da rede ao desligar [2][3] |
| Samsung (Tizen) | `PowerState` diferente de `on` em `:8001/api/v2/` [4] | Silêncio |
| LG webOS | `getPowerState`: `Active Standby`, `Suspend`, `Power Off`; `Screen Off` é TV ligada [5] | Silêncio |
| Roku que é TV | `power-mode` diferente de `PowerOn` em `device-info`; `Ready` é o standby visto [6] | Silêncio |
| Roku ligada a outra TV | Nada sobre a TV: o aparelho segue ligado | Silêncio |

Trechos das fontes abertas em 27/12/2026:

1. `androidtvremote2`, `remote.py`: `self.is_on = msg.remote_start.started`. Sobre a queda: "Server pings every 5 seconds
   if there is no command sent" e a biblioteca desiste em 16 s, o mesmo limite do app. O Home Assistant registra que os
   aparelhos "push data directly [...] enabling immediate updates for device state changes such as power state".
2. Home Assistant, `androidtv_remote`: "Some devices, like TCL, become unavailable after they are turned off, unless you
   activate the Screenless service"; os Xiaomi "become unavailable after they are turned off".
3. Home Assistant, `androidtv` (ADB): alguns aparelhos "disappear from the network when they are turned off [...] not
   responding to ping. Often, this is for approximately 50 minutes out of each hour when turned off". É a única medida de
   presença na rede encontrada numa fonte aberta, e mostra que uma TV desligada pode voltar à rede sozinha por minutos.
4. Home Assistant, `samsungtv/bridge.py`: "On some TVs, opening a websocket turns on the TV so first check "PowerState"".
   Consulta a cada 10 s. `samsungtvws` lê o mesmo endereço.
5. `aiowebostv`, `webos_client.py`: assina `getPowerState` e trata `Power Off`, `Suspend` e `Active Standby` como
   desligada.
6. `rokuecp`, `rokuecp.py`: `if info.get("power-mode") != "PowerOn": updates["standby"] = True`; a amostra de standby do
   projeto traz `Ready`. O Home Assistant consulta a cada 10 s.
7. Home Assistant, `androidtv_remote`: o Cast "does not provide reliable information about the power status of the device".
8. `python-androidtv`, `constants.py`: `dumpsys power | grep mWakefulness | grep -q Awake`.
9. Android, `AndroidManifest.xml`: `HDMI_CEC` é `signature|privileged|vendorPrivileged`.
10. Android, `IpReachabilityMonitor`: vigia "all default gateways and any on-link DNS servers" e avisa a perda da rede
    quando um deles deixa de responder.

Não foi possível abrir a documentação da Roku, o Regulamento (UE) 2023/826 nem os fóruns dos fabricantes: nada aqui se
apoia neles. Relatos de busca, não conferidos, falam em 1 a 12 minutos entre desligar e sair da rede.

## Decisão

1. **Quatro estados:** ligada, standby, desligada (fora da rede) e desconhecido. Uma só máquina decide (`TvPower`).
2. **Ordem dos sinais.** Primeiro o que a TV diz pela sessão aberta. Sem sessão, ou quando a sessão não conta a energia,
   uma pergunta própria da família (`TvFamily.look`). Só depois o silêncio.
3. **A pergunta de cada família no app.** Android TV: uma sessão curta na 6466, que nunca religa o serviço parado.
   Samsung: o HTTP, sem abrir o canal. Roku: `device-info`, e só a que diz ser TV fala de energia.
4. **O silêncio só vira "desligada"** quando a TV já falou com este processo do app nesta mesma rede, o celular ficou nela
   durante a pergunta inteira, houve ao menos 3 silêncios seguidos e passou o tempo da tabela. Recusar a conexão é
   resposta, não silêncio.
5. **Continua "desconhecido":** a TV que ainda não falou nesta rede (app recém-aberto com a TV já fora dela), a porta que
   recusa ou não diz a energia, outro aparelho no endereço, o celular sem Wi-Fi ou sob VPN e qualquer estado que ninguém
   mais acompanha.
6. **Perder a rede apaga tudo.** Ao trocar, perder ou recuperar o Wi-Fi, a TV precisa falar de novo antes de poder ser dada
   como desligada.
7. **Resposta atrasada não conta.** Cada pergunta tem número; o que a sessão disse depois, ou uma pergunta mais nova já
   respondida, a anula.
8. **A página recebe pelo evento que já existe** (`tvState`), na hora da mudança. `power` continua `on`, `off` ou
   `unknown`; o campo novo `mode` (`standby` ou `off`) tem os mesmos nomes do contrato do agente. Uma página anterior o
   ignora.

### Tempo até dizer "desligada"

Todos são parâmetros de `TvLimits`.

| Situação | Tempo |
| --- | --- |
| A TV avisa (Android TV) | Na hora |
| Samsung e Roku em standby, com o controle na tela | Até 10 s (`lookMs`), mais a resposta |
| Estava em standby e saiu da rede | A partir de 5 s de silêncio (`offAfterStandbyMs`) |
| Estava ligada e sumiu sem avisar | A partir de 15 s de silêncio (`offAfterOnMs`) |

Na Android TV que perde a energia somam-se até 16 s (`silenceMs`) para a sessão dar a queda. O tempo maior da TV que estava
ligada dá chance a um Wi-Fi que caiu e volta.

### Custo

- Só com o app na tela e até 150 s depois do último uso do controle (`frontUsedMs`). Com a tela apagada, nenhuma pergunta.
- Android TV com sessão aberta: nenhuma pergunta. Nos outros casos, uma a cada 10 s, ou 2 s depois de cada silêncio
  enquanto se decide. São uma conexão TCP e uma resposta pequena na rede local; na Android TV sem sessão, também um TLS.
- Não foi medido o gasto de bateria. O teto é de umas 15 perguntas por uso, sem acordar o celular.

## Consequências

- TV em standby aparece como desligada mesmo quando não aceita sessão, como fazem algumas Samsung.
- **Limite conhecido:** uma TV ligada cujo Wi-Fi cai por mais de 15 s, ou que troca de endereço com o app aberto, é dada
  como desligada até responder ou ser achada no endereço novo. Pela rede não há como distinguir.
- Uma TV que volta à rede sozinha em standby passa de `off` a `standby`, e os dois são "desligada" para a pessoa.
- A tela ainda não usa o estado de uma TV sem sessão: isso é o passo 2.

## Alternativas consideradas

- **Silêncio é desligada, sempre:** rápido, e erra com o celular fora da rede ou em outra casa com os mesmos endereços.
- **Perguntar ao roteador se a rede do celular está de pé:** o app não fala com o roteador, por regra (`AddressRules`), e o
  Android já o vigia [10].
- **ICMP e ARP:** o ping só diz que há um aparelho, não qual nem se a tela está ligada; a tabela ARP não é acessível a um
  app comum no Android atual. No agente a ARP continua útil para achar a TV.
- **Saída do mDNS e do SSDP:** o aviso de saída é opcional e quem perde a energia não avisa; sem ele o registro vale por
  minutos (120 s para o endereço, 75 min para o serviço, em `python-zeroconf`).
- **Cast:** não é confiável para energia [7].
- **`dumpsys power` pelo ADB:** diz bem o estado [8], mas só com a permissão que poucas TVs têm, e a 6466 já o diz.
- **HDMI-CEC:** o celular não está no cabo, e a permissão é só do sistema [9].
- **Wake-on-LAN:** liga a TV em vez de perguntar, e não tem resposta.
- **Manter uma sessão aberta para vigiar:** gasta bateria e ocupa a TV sem ninguém no controle.

## Próximos passos

Cada um pode ser entregue sozinho.

1. **App Android:** este.
2. **Tela:** mostrar "TV desligada" e "em standby" com `power` e `mode` também sem sessão, e não apagar esse estado quando
   `wake` falha.
3. **App recém-aberto:** guardar em qual rede a TV falou pela última vez, para dizer "desligada" também na abertura. Exige
   um sinal que separe duas casas com os mesmos endereços.
4. **Computador, Samsung e Android TV:** a mesma regra do silêncio no agente, com a prova da rede do PC, publicada no
   `mode` que o contrato já tem.
5. **LG webOS:** `getPowerState`, junto com o suporte à família.
6. **Ligar e tentar de novo:** com o estado certo, oferecer "Ligar" na TV desligada e "Tentar de novo" na que não responde.
7. **Endereço novo:** procurar a TV pela prova de identidade antes de dizer "desligada".
8. **Medir** em TVs reais quanto cada modelo fica na rede depois de desligar e ajustar os tempos.
