/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Serviço da tela de entrada para API: a resposta SDP à oferta do canal direto. correlationId é o id de prelogon.offer.v1 e `sessionId` é o dela. A API a entrega ao app pela rota autenticada e não a guarda.
 */
export interface PrelogonAnswerV1Message {
  v: 1;
  id: string;
  type: 'prelogon.answer.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PrelogonAnswerV1Body;
}
export interface PrelogonAnswerV1Body {
  sessionId: string;
  /**
   * A resposta SDP, com a impressão digital DTLS do serviço.
   */
  sdp: string;
}
