/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: o dono confirmou com a passkey; pede um código do ajudante do desktop seguro (`challenge`) para cada conexão do agente com ele. O agente responde com pc.unlock.codes.v1 (que devolve o requestId) e, depois dele, com command.result.v1. Só o agente que declarou a capacidade pc.unlock.v1 (depois de a API listá-la em `features`) recebe este pedido.
 */
export interface PcUnlockRequestV1Message {
  v: 1;
  id: string;
  type: 'pc.unlock.request.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: PcUnlockRequestV1Body;
}
export interface PcUnlockRequestV1Body {
  requestId: string;
}
