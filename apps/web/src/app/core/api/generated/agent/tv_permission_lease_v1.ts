/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: um celular da conta está agora na tela que avisa para aceitar o pedido na TV. Só com este prazo valendo o agente pode fazer a TV mostrar um pedido de permissão ou de pareamento. A tela o renova enquanto está aberta e visível; sem renovação ele vence sozinho. Sem resposta.
 */
export interface TvPermissionLeaseV1Message {
  v: 1;
  id: string;
  type: 'tv.permission.lease.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvPermissionLeaseV1Body;
}
export interface TvPermissionLeaseV1Body {
  leaseId: string;
  /**
   * Por quanto tempo vale a partir de agora; 0 encerra (a tela fechou ou foi para o fundo).
   */
  seconds: number;
}
