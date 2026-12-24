/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: pede as entradas que a TV diz ter (HDMI, AV, antena). O agente manda tv.inputs.v1 (com este requestId) e depois o command.result.v1 do mesmo comando. Só é enviada a agente que declara a capacidade tv.inputs.v1.
 */
export interface TvInputsRefreshV1Message {
  v: 1;
  id: string;
  type: 'tv.inputs.refresh.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvInputsRefreshV1Body;
}
export interface TvInputsRefreshV1Body {
  requestId: string;
}
