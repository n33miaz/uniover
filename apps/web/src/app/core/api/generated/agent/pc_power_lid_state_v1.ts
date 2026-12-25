/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcPowerLidStateV1BodyAction = 'nothing' | 'sleep' | 'hibernate' | 'shutdown';
export type PcPowerLidStateV1BodyAction1 = 'nothing' | 'sleep' | 'hibernate' | 'shutdown';

/**
 * Agente para API: o que o PC faz agora quando a tampa fecha, lido do plano de energia em uso do Windows, na tomada (`ac`) e na bateria (`dc`), e quando foi lido (`at`). Responde a `pc.power.lid.v1`: `correlationId` é o do pedido. `shutdown` (desligar) pode ter sido escolhido no próprio Windows: o agente o conta, mas o app não o oferece. A API o entrega a quem fez o pedido e o esquece. O agente só o manda a uma API que listou `pc.power.lid.v1` em `features`.
 */
export interface PcPowerLidStateV1Message {
  v: 1;
  id: string;
  type: 'pc.power.lid.state.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: PcPowerLidStateV1Body;
}
export interface PcPowerLidStateV1Body {
  ac: PcPowerLidStateV1BodyAction;
  dc: PcPowerLidStateV1BodyAction1;
  at: string;
}
