/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type TvInputsV1BodyInputsItemKind = 'hdmi' | 'av' | 'antenna' | 'other';

/**
 * Agente para API: as entradas que a TV disse ter, nunca uma lista suposta. Sai antes do command.result.v1 de tv.inputs.refresh.v1 (correlationId = id do comando) e repete o requestId. Vazia quando a TV não lista nenhuma. 'current' é a entrada na tela, ou null quando a TV não diz. 'name' é o nome que a TV dá e nunca vai para um registro.
 */
export interface TvInputsV1Message {
  v: 1;
  id: string;
  type: 'tv.inputs.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: TvInputsV1Body;
}
export interface TvInputsV1Body {
  requestId: string;
  /**
   * @maxItems 32
   */
  inputs: TvInputsV1BodyInputsItem[];
  current: string | null;
  at: string;
}
export interface TvInputsV1BodyInputsItem {
  id: string;
  kind: TvInputsV1BodyInputsItemKind;
  number: number | null;
  name: string | null;
}
