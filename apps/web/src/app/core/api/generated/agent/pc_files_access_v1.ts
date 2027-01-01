/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcFilesAccessV1BodyState = 'on' | 'off';

/**
 * Agente para API: se os arquivos pelo celular estão ativos neste PC. Responde a `pc.files.access.query.v1` e a `pc.files.access.off.v1` (`correlationId`).
 */
export interface PcFilesAccessV1Message {
  v: 1;
  id: string;
  type: 'pc.files.access.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcFilesAccessV1Body;
}
export interface PcFilesAccessV1Body {
  state: PcFilesAccessV1BodyState;
  since?: string;
  at: string;
}
