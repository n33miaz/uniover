/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: a lista completa dos robôs que este PC pode guardar. O agente apaga a chave de todos os outros e só então responde ok; um id que ele não tem não é erro. Vai a cada hello com vacuum.v1 e a cada mudança.
 */
export interface VacuumKeepV1Message {
  v: 1;
  id: string;
  type: 'vacuum.keep.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: VacuumKeepV1Body;
}
export interface VacuumKeepV1Body {
  /**
   * Vazia: este PC não guarda nenhum.
   *
   * @maxItems 8
   */
  robotIds:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string];
}
