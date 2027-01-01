/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: a permissão da TV, selada pelo app para a chave pública desta entrega. A entrega acaba aqui, mesmo se o pedido falhar. O agente a abre, confere a TV escolhida e o id que ela informa, conecta uma vez e compara o certificado nessa mesma conexão, antes de escrever nela o token. Só passa a usar a permissão se a TV a aceitar. Responde com command.result.v1. A API não abre, não guarda e não registra o texto selado.
 */
export interface TvAccessPutV1Message {
  v: 1;
  id: string;
  type: 'tv.access.put.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvAccessPutV1Body;
}
export interface TvAccessPutV1Body {
  transferId: string;
  /**
   * O id opaco da TV em tv.discovery.v1. Se o PC controla outra, a resposta é tv_not_selected.
   */
  tvId: string;
  /**
   * Chave pública descartável (65 bytes), nonce (12 bytes), texto cifrado e etiqueta (16 bytes), nesta ordem, em base64 padrão com preenchimento. O README dá os parâmetros e contracts/tv/seal.v1.json, os vetores.
   */
  sealed: string;
}
