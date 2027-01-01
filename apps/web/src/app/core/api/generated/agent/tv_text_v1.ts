/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: digitar um texto no campo em foco da TV. O agente reconcilia com o que já digitou; texto vazio apaga tudo o que ele digitou.
 */
export interface TvTextV1Message {
  v: 1;
  id: string;
  type: 'tv.text.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.
   */
  operationId?: string;
  body: TvTextV1Body;
}
export interface TvTextV1Body {
  text: string;
}
