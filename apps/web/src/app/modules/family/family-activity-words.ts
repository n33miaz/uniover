import type { components } from '../../core/api/generated/schema';
import { pcActionLabel } from '../../core/audit/pc-action-labels';

export type Activity = Readonly<components['schemas']['AuditItem']>;

/** The last words under the activities. They are known before the answer, so the wait keeps their exact room. */
export const ONLY_YOURS = $localize`:@@family.activity.only-yours:Aqui só aparece o que foi feito nas suas coisas.`;

const DAY = 24 * 60 * 60_000;
const DATE = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

/** What a member does with a TV. One that is not here is only a use of it: a code never gets to the screen. */
function tvText(action: string): string {
  switch (action) {
    case 'tv.key':
      return $localize`:@@family.activity.tv-key:Controle da TV usado`;
    case 'tv.text':
      return $localize`:@@family.activity.tv-text:Texto enviado à TV`;
    case 'tv.app.launch':
      return $localize`:@@family.activity.tv-app:App aberto na TV`;
    case 'tv.wake':
      return $localize`:@@family.activity.tv-wake:TV acordada`;
    case 'tv.power-off':
      return $localize`:@@family.activity.tv-off:TV desligada`;
    case 'tv.power-schedule':
      return $localize`:@@family.activity.tv-schedule:Desligamento da TV agendado`;
    case 'tv.input.select':
      return $localize`:@@family.activity.tv-input:Entrada da TV trocada`;
    case 'tv.cleanup':
      return $localize`:@@family.activity.tv-cleanup:Limpeza da TV`;
    default:
      return $localize`:@@family.activity.tv:TV usada`;
  }
}

/** What the person did, and with which PC: the line of a TV does not say which one it was. */
export function activityText({ module, action, target }: Activity): string {
  if (module === 'tv') return tvText(action);
  const text = pcActionLabel(action) ?? $localize`:@@family.activity.pc:PC usado`;
  const name = target?.trim();
  return name ? `${text}: ${name}` : text;
}

/** When it was: "Hoje, 14h05", "Ontem, 23h" or "01/12, 7h30". */
export function activityWhen({ module, outcome, occurredAt }: Activity, now: Date): string {
  const at = new Date(occurredAt);
  const minutes = at.getMinutes();
  const hour = `${at.getHours()}h${minutes ? String(minutes).padStart(2, '0') : ''}`;
  const startOf = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((startOf(now) - startOf(at)) / DAY);
  const day =
    days === 0
      ? $localize`:@@family.activity.today:Hoje`
      : days === 1
        ? $localize`:@@family.activity.yesterday:Ontem`
        : DATE.format(at);
  const when = `${day}, ${hour}`;
  // The words of a PC already say when it did not work.
  return module === 'tv' && outcome !== 'success'
    ? $localize`:@@family.activity.not-done:${when}:when:. Não funcionou`
    : when;
}
