import type { ScreenPhase } from '../data/screen-connection-state';
import type { ScreenFailureCause } from '../data/screen-failure';
import type { ScreenMonitor } from '../data/screen-viewer';

/** Message shown when the server or the PC refused the view; `null` when the cause is not a refusal. */
export function refusalText(cause: ScreenFailureCause | null): string | null {
  switch (cause) {
    case 'forbidden':
      return $localize`:@@pc.screen.refused.server:O servidor não liberou a visualização da tela do PC para esta conta.`;
    case 'device-denied':
      return $localize`:@@pc.screen.refused.pc:O PC não permitiu este aparelho a ver a tela. Em uma hora, toque na tela para tentar de novo.`;
    case 'device-pending':
      return $localize`:@@pc.screen.approval-pending:Para ver a tela, aprove este aparelho no PC.`;
    case 'device-unknown':
      return $localize`:@@pc.screen.approval-unknown:O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.`;
    default:
      return null;
  }
}

/** How a dropped session ends: with the notice the PC gave before closing, or as a failure. */
export function closingPhase(state: string): ScreenPhase {
  switch (state) {
    case 'locked':
      return 'locked';
    case 'stopped':
      return 'stopped';
    default:
      return 'failed';
  }
}

/** Size the next frame must have for a monitor, never wider than the monitor itself. */
export function expectedFrameSize(
  requestedWidth: number,
  monitor: Pick<ScreenMonitor, 'width' | 'height'>,
): { width: number; height: number } {
  const width = Math.min(requestedWidth, monitor.width);
  return { width, height: Math.max(1, Math.round((monitor.height * width) / monitor.width)) };
}

/** Monitor to show after a new list: the selected one, else the primary, else the first. */
export function chooseMonitor(
  monitors: readonly ScreenMonitor[],
  selectedId: number | null,
): ScreenMonitor {
  return (
    monitors.find((item) => item.id === selectedId) ??
    monitors.find((item) => item.primary) ??
    monitors[0]
  );
}

/** Whether a new monitor list means a different arrangement than the one on screen. */
export function arrangementChanged(input: {
  readonly gone: boolean;
  readonly beforeLayout: number | null;
  readonly layout: number | null;
  readonly before: ScreenMonitor | null;
  readonly chosen: ScreenMonitor;
}): boolean {
  const { before, chosen } = input;
  return (
    input.gone ||
    input.beforeLayout !== input.layout ||
    before === null ||
    before.id !== chosen.id ||
    before.width !== chosen.width ||
    before.height !== chosen.height
  );
}
