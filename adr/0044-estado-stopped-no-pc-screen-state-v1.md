# 0044. Estado `stopped` no `pc.screen.state.v1` sem nova versão

- **Status:** Aceito
- **Data:** 22/12/2026

## Contexto

O `contracts/README.md` manda criar um novo `type` (`.v2`) quando uma mudança é incompatível. O esquema de
`pc.screen.state.v1` tem uma lista fechada de estados. Ele foi publicado com `ok`, `locked` e `elevated` (v0.80.0 a
v0.81.2) e ganhou `stopped`, a parada pela bandeja do PC, na v0.82.0, sem `.v2` (commit `5f286389d`, #796). Um leitor
do esquema anterior recusa o valor novo, então a mudança era incompatível.

O parser de estados dos apps v0.80.0 a v0.81.2 rejeita `stopped`. A visualização termina de qualquer forma, porque o
PC fecha o canal; só o texto fica errado:

- v0.81.2: "O PC enviou dados que o app não entendeu.", em vez de "A conexão com o PC caiu.", que ele mostraria se o
  canal só fechasse.
- v0.80.0: a mesma falha de um canal fechado, sem diferença.

O agente envia `stopped` sem olhar a versão do app, e nada no canal diz ao PC quais estados o app entende: a mensagem
`auth` leva o token, e a capacidade `pc.screen.v1` é o agente que declara.

## Decisão

Mantemos o formato atual: `stopped` continua em `pc.screen.state.v1`. Aceitamos esta exceção à regra de versionamento,
e só esta.

Trocar agora, por uma mensagem `.v2` ou por um opt-in do app, tiraria o aviso de parada dos apps publicados desde a
v0.82.0: eles recusam uma mensagem que não conhecem e não anunciam o que aceitam.

Para o próximo estado novo, antes de o agente enviá-lo, o app lista na autenticação os estados que aceita, ou a mensagem
ganha um `.v2`. Isso pede uma issue própria, com agente, app e contratos.

## Consequências

- Os apps v0.80.0 a v0.81.2 não mudam e, na v0.81.2, continuam mostrando o texto errado quando o dono encerra o
  compartilhamento.
- Acrescentar um valor a uma lista fechada de um `type` publicado continua sendo mudança incompatível. Este ADR não é
  precedente.
- Não foi medido quantos apps v0.80.0 a v0.81.2 ainda estão em uso.
- Os pares de versões não foram executados de ponta a ponta: a conclusão vem dos parsers e esquemas de cada release e da
  leitura das telas antigas.

## Alternativas consideradas

- **Enviar a parada numa mensagem `.v2`:** os apps antigos continuariam sem o aviso, e os publicados desde a v0.82.0 o
  perderiam.
- **O app listar os estados em `auth` e o agente só enviar `stopped` a quem listar:** os apps antigos voltariam a
  mostrar a falha de conexão, mas os publicados desde a v0.82.0 não enviam a lista e perderiam o aviso.
- **Retirar `stopped` do `v1`:** quebraria uma segunda versão publicada da mensagem e tiraria o aviso de todos os apps
  que hoje o mostram.
