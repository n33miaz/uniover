/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Agente para API: os códigos abertos do ajudante, um por conexão, a sessão do Windows dele e as chaves que ele aceita. Sai antes do command.result.v1 do mesmo comando (correlationId = id do comando) e repete o requestId de pc.unlock.request.v1. A API não os registra.
 */
export interface PcUnlockCodesV1Message {
  v: 1;
  id: string;
  type: 'pc.unlock.codes.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcUnlockCodesV1Body;
}
export interface PcUnlockCodesV1Body {
  requestId: string;
  /**
   * Sessão do Windows em que o ajudante roda.
   */
  session: number;
  /**
   * As chaves públicas fixadas no PC (`keys` do unlock.json): os 16 primeiros caracteres do SHA-256 da chave crua de 32 bytes, em hexadecimal. A API assina com a chave atual se ela estiver aqui, ou com a anterior durante uma troca.
   *
   * @minItems 1
   * @maxItems 4
   */
  keyIds: [string] | [string, string] | [string, string, string] | [string, string, string, string];
  /**
   * Códigos de 32 bytes em hexadecimal minúsculo, sem repetição.
   *
   * @minItems 1
   * @maxItems 4
   */
  codes: [string] | [string, string] | [string, string, string] | [string, string, string, string];
}
