/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: para um envio, uma busca ou uma mudança em andamento. `targetId` é o `transferId` ou o `changeId`. O que já terminou fica como está; a parte de um envio cancelado é apagada. Responde `command.result.v1`, também quando não havia nada em andamento. A API só a manda ao agente que declarou a capacidade `pc.files.v1`.
 */
export interface PcFilesCancelV1Message {
  v: 1;
  id: string;
  type: 'pc.files.cancel.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando do PC (`X-Operation-Id`), para ligar o registro da API ao do agente. Só aparece em comandos `pc.*` que NÃO são o movimento do mouse e só vai a um agente que declarou a capacidade `pc.op.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). Nunca leva texto, teclas nem coordenadas: é só um código.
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
  body: PcFilesCancelV1Body;
}
export interface PcFilesCancelV1Body {
  targetId: string;
}
