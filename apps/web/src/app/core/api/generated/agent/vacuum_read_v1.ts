/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: lê o robô agora. O agente manda vacuum.state.v1 antes do command.result.v1.
 */
export interface VacuumReadV1Message {
  v: 1;
  id: string;
  type: 'vacuum.read.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: VacuumReadV1Body;
}
export interface VacuumReadV1Body {
  robotId: string;
}
