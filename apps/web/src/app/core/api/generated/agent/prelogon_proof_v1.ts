/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para o serviço da tela de entrada: a prova assinada que responde ao código de prelogon.challenge.v1. Tem domínio próprio (`uniover-prelogon-proof-v1`): a prova da tela de bloqueio não vale aqui, nem o contrário. Os bytes estão em secure-desktop/vectors/prelogon-proof.v1.json. O serviço a entrega ao ajudante e responde com prelogon.result.v1. correlationId é nulo.
 */
export interface PrelogonProofV1Message {
  v: 1;
  id: string;
  type: 'prelogon.proof.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: null;
  body: PrelogonProofV1Body;
}
export interface PrelogonProofV1Body {
  sessionId: string;
  /**
   * Prova de 99 bytes em hexadecimal minúsculo: versão (1), código (32), janela em segundos (u16 little-endian, de 1 a 120) e assinatura Ed25519 (64).
   */
  proof: string;
}
