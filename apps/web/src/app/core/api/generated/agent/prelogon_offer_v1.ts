/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para o serviço da tela de entrada: o app quer abrir o canal direto (WebRTC) antes do primeiro logon. O canal só leva a tela de entrada e o que se digita nela, por isso não há escopos. `sessionId` identifica a conexão nas mensagens seguintes. O serviço responde com prelogon.answer.v1 e prelogon.challenge.v1 ou, se não puder atender, com prelogon.result.v1. A oferta sozinha não libera a tela nem a digitação: falta a prova. correlationId é nulo.
 */
export interface PrelogonOfferV1Message {
  v: 1;
  id: string;
  type: 'prelogon.offer.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: null;
  body: PrelogonOfferV1Body;
}
export interface PrelogonOfferV1Body {
  sessionId: string;
  /**
   * A oferta SDP do app.
   */
  sdp: string;
  /**
   * Token de uso único que a primeira mensagem do canal precisa apresentar.
   */
  token: string;
  /**
   * A vida do token, contada pelo serviço a partir do recebimento.
   */
  tokenTtlSeconds: number;
  /**
   * O teto da vida do canal, que nunca passa da sessão do app que o autorizou. A janela da prova, de no máximo 120 s, continua valendo dentro dele.
   */
  maxLifetimeSeconds: number;
}
