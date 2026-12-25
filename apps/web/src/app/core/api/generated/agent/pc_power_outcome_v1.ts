/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcPowerOutcomeV1BodyAction = 'SHUTDOWN' | 'RESTART';
export type PcPowerOutcomeV1BodyOutcome =
  'refused' | 'lost' | 'cancelled' | 'scheduled' | 'unscheduled';

/**
 * Agente para API: a contagem de desligar ou reiniciar (`pc.power.v1`/`pc.power.v2`) não terminou no que o app pediu. `countdownId` é o identificador opaco da contagem: o `id` do comando `pc.power` que a agendou (nada de quem pediu vai ao agente). `refused`: ao fim da contagem o Windows recusou o pedido (política, permissão; `code` é o código de saída do `shutdown.exe`, quando houve); `lost`: o agente reiniciou no meio da contagem, que vivia só na memória dele, e o PC não vai desligar nem reiniciar; `cancelled`: quem está no PC cancelou no aviso da tela. Num desligamento agendado, `lost` também é a hora que passou com o PC dormindo ou desligado. `at` é quando aconteceu, no relógio do agente. Dois valores não são desfecho, e sim o agendamento de agora (`pc.power.v1` com `delaySeconds`), mandado a cada conexão e a cada mudança: `scheduled` (o PC vai desligar em `at`, a hora marcada) e `unscheduled` (aquele agendamento não espera mais). A API só os guarda na memória, sem auditoria nem confirmação, e eles só vão a uma API que listou `pc.power.schedule.v1`. A API grava na auditoria a falha (`pc_shutdown_failed`/`pc_restart_failed`) ou o cancelamento (`pc_shutdown_cancelled`), uma vez por contagem, com quem pediu se ela ainda lembra daquela contagem, e devolve o desfecho em `GET /api/v1/pc/status` (`power`) só enquanto ele for da contagem mais recente, para o app parar de oferecer o cancelamento. Só vai a uma API que listou `pc.power.outcome.v1` em `features` (uma anterior recusaria o tipo). Ao agente que declarou `pc.power.outcome.ack.v1`, a API responde com `pc.power.outcome.ack.v1` depois de gravar (ou se já tinha gravado); até essa confirmação o agente guarda o desfecho e o reenvia. Sem a capacidade, sem resposta.
 */
export interface PcPowerOutcomeV1Message {
  v: 1;
  id: string;
  type: 'pc.power.outcome.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: PcPowerOutcomeV1Body;
}
export interface PcPowerOutcomeV1Body {
  countdownId: string;
  action: PcPowerOutcomeV1BodyAction;
  outcome: PcPowerOutcomeV1BodyOutcome;
  code?: number;
  at: string;
}
