/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcPowerV2BodyAction =
  | 'LOCK'
  | 'SLEEP'
  | 'SHUTDOWN'
  | 'CANCEL_SHUTDOWN'
  | 'RESTART'
  | 'LOGOFF'
  | 'HIBERNATE'
  | 'MONITOR_OFF';

/**
 * API para agente: energia do PC, com as ações do `pc.power.v1` e mais quatro. `LOCK` bloqueia a sessão; `SLEEP` suspende; `HIBERNATE` hiberna; `MONITOR_OFF` apaga a tela (o PC segue ligado e qualquer toque no mouse a acende); `SHUTDOWN` e `RESTART` agendam o desligamento ou o reinício com uma contagem cancelável no agente, que ao fim pede ao Windows sem forçar o fechamento dos programas (eles podem pedir para salvar), e `CANCEL_SHUTDOWN` cancela essa contagem; `LOGOFF` encerra a sessão do Windows: os programas abertos são chamados a fechar e podem pedir para salvar e o agente cai com a sessão, só voltando quando alguém entrar de novo. Só vai a quem declara a capacidade `pc.power.v2`. Quem confirma com a pessoa é o app e a API; fora essa contagem, o agente não repete nem adia nada.
 */
export interface PcPowerV2Message {
  v: 1;
  id: string;
  type: 'pc.power.v2';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.
   */
  operationId?: string;
  /**
   * O aparelho do app que originou o comando do PC (opcional): um código estável da sessão (a família da sessão do app). Vem junto com `deviceName`, o nome para mostrar ao dono na pergunta "Permitir que <nome> controle este PC?". Só vai a um agente que declarou a capacidade `pc.device.v1` (a aprovação de aparelho novo no PC) e vale também para a oferta do canal direto: o canal herda o aparelho da oferta.
   */
  deviceId?: string;
  /**
   * O nome do aparelho para a pergunta de aprovação no PC (ver `deviceId`): até 60 caracteres, sem texto de controle.
   */
  deviceName?: string;
  body: PcPowerV2Body;
}
export interface PcPowerV2Body {
  action: PcPowerV2BodyAction;
}
