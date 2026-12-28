/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Uma palavra de `options`, ou verdadeiro ou falso. Ausente, nunca `null`, numa ação.
 */
export type VacuumCommandV1BodyValue = boolean | string;

/**
 * API para agente: um comando ao robô. O agente lê, envia uma vez e lê de novo; manda vacuum.state.v1 com o que leu antes do command.result.v1. Nada é repetido: sem confirmação, o erro é uncertain.
 */
export interface VacuumCommandV1Message {
  v: 1;
  id: string;
  type: 'vacuum.command.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: VacuumCommandV1Body;
}
export interface VacuumCommandV1Body {
  robotId: string;
  /**
   * O `id` de um dos `controls` do robô.
   */
  control: string;
  value?: VacuumCommandV1BodyValue;
}
