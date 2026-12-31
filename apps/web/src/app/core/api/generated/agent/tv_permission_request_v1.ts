/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: pede à TV Samsung a permissão do UniOver (o aviso 'Permitir' na tela da TV). O agente responde em até 10 s com command.result.v1 (ok: a TV recebeu o pedido; erro: unsupported, tv_unreachable, tv_standby, permission_refused, pair_timeout, pair_failed, permission_in_progress, tv_not_selected, agent_stopping) e, quando a pessoa aceita, recusa ou o tempo acaba, manda tv.permission.v1. Só acontece por este pedido e com um tv.permission.lease.v1 valendo (senão, permission_screen_required): o agente nunca pede a permissão sozinho. 'tvId' (opcional, só para quem declara tv.target.v1) é o id opaco de tv.discovery.v1 da TV do pedido: se o computador controla outra, responde tv_not_selected e nenhuma TV pergunta.
 */
export interface TvPermissionRequestV1Message {
  v: 1;
  id: string;
  type: 'tv.permission.request.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvPermissionRequestV1Body;
}
export interface TvPermissionRequestV1Body {
  tvId?: string;
}
