/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: troca o texto da área de transferência do PC. `text`: 1 a 5000 caracteres, sem caracteres de controle além de tabulação e quebra de linha. Responde `command.result.v1`; erros: `unsupported`, `invalid_message`, `failed`. O texto nunca vai para o registro nem para a auditoria. A API só a usa para o agente que declarou a capacidade `pc.clipboard.v1`.
 */
export interface PcClipboardSetV1Message {
  v: 1;
  id: string;
  type: 'pc.clipboard.set.v1';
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
  body: PcClipboardSetV1Body;
}
export interface PcClipboardSetV1Body {
  text: string;
}
