import { Component, Injectable, computed, inject, input, signal } from '@angular/core';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { TvIcon } from '../../shared/ui/tv-icon';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The time each choice gives. A chosen day counts as one day, as when it is extended; the weekend, as two. */
const LENGTHS: Readonly<Record<string, number>> = {
  hours: HOUR,
  day: DAY,
  date: DAY,
  weekend: 2 * DAY,
  week: 7 * DAY,
  month: 30 * DAY,
};
/** Two notices for each family an account can be in. */
const KEPT = 20;

/** The notice before the end and the one after it: each is closed on its own. */
export type NoticePart = 'before' | 'after';

/** How long before the end the notice appears: the last tenth of the time, from 10 minutes to one day. */
function lastPart(length: string | null): number {
  const [choice, hours] = (length ?? '').split(':');
  const whole = (LENGTHS[choice] ?? 0) * (choice === 'hours' ? Number(hours) : 1);
  return Math.min(Math.max(whole / 10, 10 * MINUTE), DAY);
}

/** Which notice an end has now; `null`: it has nothing to say yet. */
export function noticePart(until: string, length: string | null, now: Date): NoticePart | null {
  const left = new Date(until).getTime() - now.getTime();
  if (left <= 0) return 'after';
  return left <= lastPart(length) ? 'before' : null;
}

/** "Seu acesso acaba às 18h.". The end is the first instant without the access: midnight is the last minute of the day before. */
function endText(end: Date, now: Date): string {
  const midnight = end.getHours() === 0 && end.getMinutes() === 0;
  const last = midnight ? new Date(end.getTime() - MINUTE) : end;
  const minutes = last.getMinutes();
  const time = `${last.getHours()}h${minutes ? String(minutes).padStart(2, '0') : ''}`;
  const hour =
    last.getHours() === 1
      ? $localize`:@@family.notice.at-one:à ${time}:time:`
      : $localize`:@@family.notice.at:às ${time}:time:`;
  // It never appears more than one day before.
  return last.toDateString() === now.toDateString()
    ? $localize`:@@family.notice.today:Seu acesso acaba ${hour}:hour:.`
    : $localize`:@@family.notice.tomorrow:Seu acesso acaba amanhã, ${hour}:hour:.`;
}

/** The notices closed on this device, for each account. */
@Injectable({ providedIn: 'root' })
export class NoticesClosed {
  private readonly me = inject(SessionState).accountId;
  /** The ones closed here, also where the device stores nothing. */
  private readonly closed = signal<readonly string[]>([]);

  has(part: NoticePart, until: string): boolean {
    const id = this.id(part, until);
    return this.closed().includes(`${this.key()} ${id}`) || this.stored().includes(id);
  }

  close(part: NoticePart, until: string): void {
    const id = this.id(part, until);
    const all = [id, ...this.stored()].slice(0, KEPT);
    this.closed.update((closed) => [...closed, `${this.key()} ${id}`]);
    try {
      localStorage.setItem(this.key(), JSON.stringify(all));
    } catch {
      // Without storage it stays closed until the app opens again.
    }
  }

  private id(part: NoticePart, until: string): string {
    return `${part} ${until}`;
  }

  /** The account is in the name: leaving with "apagar os dados deste aparelho" takes it too. */
  private key(): string {
    return `uniover.family-notice.${this.me() ?? ''}`;
  }

  private stored(): readonly string[] {
    try {
      const all: unknown = JSON.parse(localStorage.getItem(this.key()) ?? '[]');
      return Array.isArray(all) ? (all as string[]) : [];
    } catch {
      return [];
    }
  }
}

/**
 * The notice to who received an access, before its end and after it. Whoever places it says the end and the length: it asks
 * nothing from the API. Closed, it does not come back for the same end; the one after
 * the end is closed apart from the one before it.
 */
@Component({
  selector: 'app-family-notice',
  imports: [TvIcon],
  template: `
    @if (sentences(); as sentences) {
      <div class="ui-notice warn" role="status">
        <p>
          @for (sentence of sentences; track sentence) {
            <span>{{ sentence }}</span>&ngsp;
          }
        </p>
        <button
          type="button"
          aria-label="Fechar o aviso"
          i18n-aria-label="@@family.notice.close"
          (click)="close()"
        >
          <app-tv-icon name="close" />
        </button>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .ui-notice {
      align-items: center;
      justify-content: space-between;
      gap: var(--space-1);
      padding-block: var(--space-1);
      padding-right: var(--space-1);
    }
    p {
      margin: 0;
    }
    /* Each sentence breaks as a whole. */
    span {
      display: inline-block;
    }
    button {
      display: grid;
      flex: none;
      place-items: center;
      width: var(--tap);
      height: var(--tap);
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--a-ink);
      cursor: pointer;
      touch-action: manipulation;
    }
    button:focus-visible {
      outline-offset: -3px;
    }
  `,
})
export class FamilyNotice {
  private readonly now = inject(ClockService).now;
  private readonly closed = inject(NoticesClosed);

  /** The first instant without the access; null: it has no end. */
  readonly until = input.required<string | null>();
  /** The choice that gave the end (`hours:3`, `day`, `date:2027-01-31`). */
  readonly length = input.required<string | null>();

  private readonly part = computed(() => {
    const until = this.until();
    const part = until && noticePart(until, this.length(), this.now());
    return part && !this.closed.has(part, until) ? part : null;
  });

  protected readonly sentences = computed(() => {
    switch (this.part()) {
      case 'after':
        return [
          $localize`:@@family.notice.over:Seu acesso acabou.`,
          $localize`:@@family.notice.ask:Peça mais tempo a quem convidou.`,
        ];
      case 'before':
        return [endText(new Date(this.until()!), this.now())];
      default:
        return null;
    }
  });

  protected close(): void {
    const part = this.part();
    if (part) this.closed.close(part, this.until()!);
  }
}
