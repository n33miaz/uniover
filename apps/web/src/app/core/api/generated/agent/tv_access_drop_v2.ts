/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: encerra só a entrega nomeada. Se ela está aberta, cancela; se foi ela que instalou a permissão do celular guardada para esta TV, apaga a permissão antes de responder. Qualquer outra entrega não muda nada. A permissão que o próprio PC ganhou fica. Responde com command.result.v1; não ter nada desta entrega também é ok.
 */
export interface TvAccessDropV2Message {
  v: 1;
  id: string;
  type: 'tv.access.drop.v2';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvAccessDropV2Body;
}
export interface TvAccessDropV2Body {
  transferId: string;
  /**
   * O id opaco da TV em tv.discovery.v1. Vale também para uma TV que o PC não controla agora.
   */
  tvId: string;
}
