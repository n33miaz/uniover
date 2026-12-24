/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: a sessão de tela aberta (`sessionId`, escopo `screen`) segue por mais um período, sem oferta nova. A API só a manda depois de conferir de novo, com as regras da oferta, a permissão da pessoa, a sessão de login, o aparelho e o canal de controle (`parentSessionId`). `maxLifetimeSeconds` conta a partir do envio e substitui o prazo de antes: sem outra confirmação a sessão termina no fim dele. O agente só estende a tela que tem aberta agora, ligada a esse canal de controle e a esse aparelho, ainda aprovado, e que o dono não parou; senão recusa sem mexer nela. Responde com command.result.v1. Um agente anterior a esta mensagem responde `invalid_message`, e o app renova por uma oferta nova.
 */
export interface PcRtcExtendV1Message {
  v: 1;
  id: string;
  type: 'pc.rtc.extend.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * O aparelho do app que originou o comando do PC (opcional): um código estável da sessão (a família da sessão do app). Vem junto com `deviceName`, o nome para mostrar ao dono na pergunta "Permitir que <nome> controle este PC?". Só vai a um agente que declarou a capacidade `pc.device.v1` (a aprovação de aparelho novo no PC) e vale também para a oferta do canal direto: o canal herda o aparelho da oferta.
   */
  deviceId: string;
  /**
   * O nome do aparelho para a pergunta de aprovação no PC (ver `deviceId`): até 60 caracteres, sem texto de controle.
   */
  deviceName?: string;
  body: PcRtcExtendV1Body;
}
export interface PcRtcExtendV1Body {
  sessionId: string;
  parentSessionId: string;
  maxLifetimeSeconds: number;
}
