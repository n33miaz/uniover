/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: começa a entrega, a este PC, da permissão que a TV Samsung deu ao celular. O agente cria um par P-256 só para ela, em memória, que vale 5 minutos e um uso, mostra o código na tela do PC e manda tv.access.offer.v1 antes do command.result.v1. Com outra entrega aberta neste PC, responde busy e não mexe nela. Se o PC já tem uma permissão que funciona, responde already_allowed e não mostra código.
 */
export interface TvAccessBeginV1Message {
  v: 1;
  id: string;
  type: 'tv.access.begin.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvAccessBeginV1Body;
}
export interface TvAccessBeginV1Body {
  transferId: string;
  /**
   * O id opaco da TV em tv.discovery.v1. Se o PC controla outra, a resposta é tv_not_selected.
   */
  tvId: string;
  /**
   * O nome da TV, só para a janela do PC.
   */
  name: string;
}
