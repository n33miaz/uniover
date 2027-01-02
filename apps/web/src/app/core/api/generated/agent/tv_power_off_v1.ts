/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: desliga a TV somente depois de ler que ela está ligada e nunca a liga. Só é enviada a agente que declara a capacidade tv.power.off.v1. O resultado é command.result.v1: ok=true significa off; ok=false usa em error.code um destes: already_off, uncertain, offline ou failed; tv_not_selected (o 'tvId' é de uma TV que o computador não conhece), tv_permission_needed (não há permissão guardada que sirva para essa TV, e nada foi enviado) ou outro código é falha. 'tvId' (opcional, só para quem declara tv.power.off.target.v1) é o id opaco de tv.discovery.v1 da TV do pedido: se o computador já controlou essa TV e hoje controla outra, só ela recebe a tecla, com a permissão já guardada, e a que ele controla não recebe nada. Nenhum pedido faz uma TV mostrar uma pergunta.
 */
export interface TvPowerOffV1Message {
  v: 1;
  id: string;
  type: 'tv.power.off.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.
   */
  operationId?: string;
  body: TvPowerOffV1Body;
}
export interface TvPowerOffV1Body {
  tvId?: string;
}
