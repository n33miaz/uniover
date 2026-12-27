import type { PcPowerOutcome } from '../../../core/modules/pc-availability';
import type { PcFailure, PcFailureKind } from '../data/pc-failure';

/** As falhas em que o pedido pode ter chegado ao PC: a tela não afirma nem que agendou, nem que não. */
const UNCERTAIN: ReadonlySet<PcFailureKind> = new Set<PcFailureKind>([
  'network',
  'offline',
  'reconnecting',
  'timeout',
  'unknown',
]);

export function outcomeText(outcome: PcPowerOutcome): string {
  const restart = outcome.action === 'RESTART';
  if (outcome.outcome === 'cancelled') {
    return restart
      ? $localize`:@@pc.power.restart-cancelled-on-pc:O reinício foi cancelado na tela do PC.`
      : $localize`:@@pc.power.shutdown-cancelled-on-pc:O desligamento foi cancelado na tela do PC.`;
  }
  if (outcome.outcome === 'refused') {
    return restart
      ? $localize`:@@pc.power.restart-refused:O Windows recusou reiniciar. O PC segue ligado.`
      : $localize`:@@pc.power.shutdown-refused:O Windows recusou desligar. O PC segue ligado.`;
  }
  return restart
    ? $localize`:@@pc.power.restart-lost:O agente do PC reiniciou no meio da contagem. O PC não vai reiniciar.`
    : $localize`:@@pc.power.shutdown-lost:O agente do PC reiniciou no meio da contagem. O PC não vai desligar.`;
}

export function scheduleFailure({ kind, message }: PcFailure): string {
  if (kind === 'cancelled' || kind === 'countdown-gone') return message;
  return UNCERTAIN.has(kind)
    ? $localize`:@@pc.power.schedule-uncertain:${message}:reason: Não deu para confirmar o agendamento: vale o que aparecer aqui.`
    : $localize`:@@pc.power.schedule-unchanged:${message}:reason: Nada mudou no agendamento.`;
}
