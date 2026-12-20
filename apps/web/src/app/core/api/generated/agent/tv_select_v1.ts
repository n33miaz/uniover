/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: passa a controlar a TV 'tvId' (o id opaco que o agente mandou em tv.discovery.v1). O agente procura de novo na rede local, grava essa TV como a deste computador e reinicia para usá-la; o pareamento ou o aviso de permissão da TV nova vêm depois, pelos comandos de sempre. Nunca leva endereço IP nem MAC.
 */
export interface TvSelectV1Message {
  v: 1;
  id: string;
  type: 'tv.select.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvSelectV1Body;
}
export interface TvSelectV1Body {
  tvId: string;
}
