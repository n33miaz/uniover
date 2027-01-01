/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: cancela a entrega aberta para esta TV e apaga deste PC a permissão que veio do celular para ela, antes de responder. A permissão que o próprio PC ganhou fica. Responde com command.result.v1; não ter nenhuma das duas também é ok.
 */
export interface TvAccessDropV1Message {
  v: 1;
  id: string;
  type: 'tv.access.drop.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvAccessDropV1Body;
}
export interface TvAccessDropV1Body {
  /**
   * O id opaco da TV em tv.discovery.v1. Vale também para uma TV que o PC não controla agora.
   */
  tvId: string;
}
