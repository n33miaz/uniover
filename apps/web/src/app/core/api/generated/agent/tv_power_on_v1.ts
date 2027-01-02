/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: liga a TV a pedido de uma pessoa. Só é enviada a agente que declara a capacidade tv.power.on.v1. O agente lê a energia antes e nunca envia a tecla sem ler que a TV está desligada. O resultado é command.result.v1: ok=true significa que a TV confirmou que ligou; ok=false usa em error.code um destes: already_on (já estava ligada), waking (fora da rede: o sinal de ligar saiu, sem esperar a TV) ou uncertain (energia não lida ou não confirmada); tv_not_selected (o 'tvId' é de uma TV que o computador não conhece) ou outro código é falha. 'tvId' (opcional, só para quem declara tv.power.on.target.v1) é o id opaco de tv.discovery.v1 da TV do pedido: se o computador já controlou essa TV e hoje controla outra, o sinal de ligar vai só para ela (waking) e a que ele controla não recebe nada.
 */
export interface TvPowerOnV1Message {
  v: 1;
  id: string;
  type: 'tv.power.on.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.
   */
  operationId?: string;
  body: TvPowerOnV1Body;
}
export interface TvPowerOnV1Body {
  tvId?: string;
}
