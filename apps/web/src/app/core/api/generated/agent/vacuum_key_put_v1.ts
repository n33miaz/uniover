/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: a chave do robô, selada pelo app para a chave pública desta entrega. O agente a abre, lê o robô uma vez para prová-la e só então a guarda; responde com command.result.v1. A API não abre, não guarda e não registra o texto selado.
 */
export interface VacuumKeyPutV1Message {
  v: 1;
  id: string;
  type: 'vacuum.key.put.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: VacuumKeyPutV1Body;
}
export interface VacuumKeyPutV1Body {
  transferId: string;
  robotId: string;
  /**
   * Chave pública descartável (65 bytes), nonce (12 bytes), texto cifrado e etiqueta (16 bytes), nesta ordem, em base64 padrão com preenchimento. O README dá os parâmetros e contracts/vacuum/seal.v1.json, os vetores.
   */
  sealed: string;
}
