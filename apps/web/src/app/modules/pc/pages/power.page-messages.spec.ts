import type { PcPowerOutcome } from '../../../core/modules/pc-availability';
import type { PcFailureKind } from '../data/pc-failure';
import { outcomeText, scheduleFailure } from './power.page-messages';

describe('outcomeText', () => {
  it.each<[PcPowerOutcome['action'], PcPowerOutcome['outcome'], string]>([
    ['SHUTDOWN', 'cancelled', 'O desligamento foi cancelado na tela do PC.'],
    ['RESTART', 'cancelled', 'O reinício foi cancelado na tela do PC.'],
    ['SHUTDOWN', 'refused', 'O Windows recusou desligar. O PC segue ligado.'],
    ['RESTART', 'refused', 'O Windows recusou reiniciar. O PC segue ligado.'],
    ['SHUTDOWN', 'lost', 'O agente do PC reiniciou no meio da contagem. O PC não vai desligar.'],
    ['RESTART', 'lost', 'O agente do PC reiniciou no meio da contagem. O PC não vai reiniciar.'],
  ])('tells how a %s that was %s ended', (action, outcome, text) => {
    expect(outcomeText({ countdownId: 'c1', action, outcome, at: '2026-01-01T00:00:00Z' })).toBe(
      text,
    );
  });
});

describe('scheduleFailure', () => {
  const message = 'Falhou.';

  it.each<PcFailureKind>(['network', 'offline', 'reconnecting', 'timeout', 'unknown'])(
    'does not say what became of the schedule after "%s"',
    (kind) => {
      expect(scheduleFailure({ kind, message })).toBe(
        'Falhou. Não deu para confirmar o agendamento: vale o que aparecer aqui.',
      );
    },
  );

  it.each<PcFailureKind>(['forbidden', 'rate-limited', 'failed'])(
    'says that nothing changed after "%s"',
    (kind) => {
      expect(scheduleFailure({ kind, message })).toBe('Falhou. Nada mudou no agendamento.');
    },
  );

  it.each<PcFailureKind>(['cancelled', 'countdown-gone'])(
    'keeps the message as it is after "%s"',
    (kind) => {
      expect(scheduleFailure({ kind, message })).toBe(message);
    },
  );
});
