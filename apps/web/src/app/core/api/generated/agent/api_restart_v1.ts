/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: outra instância da API já está no ar e esta vai sair. O agente abre uma conexão candidata e só deixa a atual depois de a nova ser confirmada. Só vai a quem declarou a capacidade transport.swap.v1.
 */
export interface ApiRestartV1Message {
  v: 1;
  id: string;
  type: 'api.restart.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: null;
  body: ApiRestartV1Body;
}
export interface ApiRestartV1Body {
  /**
   * Identificador opaco da instância que vai sair (a que manda o aviso). O agente o devolve em swapFrom, sem interpretar.
   */
  serverInstance: string;
}
