/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: uma prova assinada para cada código de pc.unlock.codes.v1, na mesma ordem. O agente apresenta cada uma (`unlock`) na conexão que pediu aquele código e responde com pc.unlock.result.v1 e, depois dele, com command.result.v1. A prova é a de secure-desktop/messages/pc.secure-desktop.unlock.v1. Só vai ao agente que declarou pc.unlock.v1.
 */
export interface PcUnlockProofsV1Message {
  v: 1;
  id: string;
  type: 'pc.unlock.proofs.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: PcUnlockProofsV1Body;
}
export interface PcUnlockProofsV1Body {
  requestId: string;
  /**
   * Provas de 99 bytes em hexadecimal minúsculo.
   *
   * @minItems 1
   * @maxItems 4
   */
  proofs: [string] | [string, string] | [string, string, string] | [string, string, string, string];
}
