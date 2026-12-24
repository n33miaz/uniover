/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: troca a TV para uma das entradas de tv.inputs.v1. O agente confere o id na lista que a TV dá na hora: um id fora dela é recusado e nada vai à TV. Só é enviada a agente que declara a capacidade tv.inputs.v1.
 */
export interface TvInputSelectV1Message {
  v: 1;
  id: string;
  type: 'tv.input.select.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvInputSelectV1Body;
}
export interface TvInputSelectV1Body {
  inputId: string;
}
