import { Component, computed, effect, inject, signal } from '@angular/core';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { FamilyApi, type Member } from './family-api';
import { FamilyNotice, NoticesClosed, noticePart } from './family-notice';

type End = Pick<Member, 'length'> & { readonly until: string };

/**
 * The one place of the notices about the end of what the account received, for the whole app. The ends are the ones of the
 * account in the families of others, which the API still brings for 30 days after them; of several, the nearest that has
 * something to say.
 */
@Component({
  selector: 'app-family-notices',
  imports: [FamilyNotice],
  template: `
    @if (nearest(); as end) {
      <app-family-notice [until]="end.until" [length]="end.length" />
    }
  `,
  styles: `
    app-family-notice {
      margin-bottom: var(--space-3);
    }
  `,
})
export class FamilyNotices {
  private readonly api = inject(FamilyApi);
  private readonly me = inject(SessionState).accountId;
  private readonly now = inject(ClockService).now;
  private readonly closed = inject(NoticesClosed);

  private readonly ends = signal<readonly End[]>([]);
  /** How many are over: one more, and the families are read again, since the end may be another by now. */
  private readonly over = computed(
    () => this.ends().filter(({ until }) => new Date(until) <= this.now()).length,
  );

  protected readonly nearest = computed(() => {
    const now = this.now();
    const distance = ({ until }: End) => Math.abs(new Date(until).getTime() - now.getTime());
    return this.ends()
      .filter(({ until, length }) => {
        const part = noticePart(until, length, now);
        return part && !this.closed.has(part, until);
      })
      .sort((a, b) => distance(a) - distance(b))
      .at(0);
  });

  constructor() {
    let last: { me: string | null; over: number } = { me: null, over: 0 };
    effect(() => {
      const next = { me: this.me(), over: this.over() };
      const ask = next.me !== last.me || next.over > last.over;
      last = next;
      if (next.me && ask) void this.load(next.me);
    });
  }

  private async load(me: string): Promise<void> {
    try {
      const { others } = await this.api.families();
      if (me !== this.me()) return;
      this.ends.set(
        others.flatMap(({ members }) =>
          members
            .filter(({ userId, paused }) => userId === me && !paused)
            .flatMap(({ until, length }) => (until ? [{ until, length }] : [])),
        ),
      );
    } catch {
      // Without an answer there is no end to tell; the next opening asks again.
    }
  }
}
