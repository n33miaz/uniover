/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Serviço da tela de entrada para API: o código de uso único que a prova precisa assinar, dado pelo ajudante para esta conexão. correlationId é o id de prelogon.offer.v1. A API não o registra e só o assina depois da confirmação com a passkey por quem pareou o PC.
 */
export interface PrelogonChallengeV1Message {
  v: 1;
  id: string;
  type: 'prelogon.challenge.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PrelogonChallengeV1Body;
}
export interface PrelogonChallengeV1Body {
  sessionId: string;
  /**
   * Sessão do Windows em que o ajudante roda; entra na assinatura.
   */
  windowsSession: number;
  /**
   * As chaves públicas fixadas no PC: os 16 primeiros caracteres do SHA-256 da chave crua de 32 bytes, em hexadecimal, como em pc.unlock.codes.v1.
   *
   * @minItems 1
   * @maxItems 4
   */
  keyIds: [string] | [string, string] | [string, string, string] | [string, string, string, string];
  /**
   * Código de 32 bytes em hexadecimal minúsculo.
   */
  code: string;
}
