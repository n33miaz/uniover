import { DestroyRef, Injectable, Signal, computed, inject, signal } from '@angular/core';
import { SessionNoticeState } from '../../../core/session/session-notice-state';

/** How much a notice asks of the person, from the most to the least urgent. */
export type NoticeLevel = 'action' | 'error' | 'progress' | 'info';

export interface NoticeContent {
  readonly level: NoticeLevel;
  /** The one line on the screen. */
  readonly label: string;
  /** The whole sentence, for screen readers. */
  readonly detail: string;
  /** Something is under way: a spinner takes the place of the icon. */
  readonly busy?: boolean;
  readonly button?: {
    readonly text: string;
    /** The accessible name, when the text alone does not say enough. */
    readonly name?: string;
    readonly disabled?: boolean;
    readonly run: () => void;
  };
  /** Present when the person may send the notice away. */
  readonly dismiss?: () => void;
}

/** What an owner has to say: a notice, a `dialog` it draws itself (and no notice shows meanwhile) or nothing. */
export type NoticeClaim = NoticeContent | 'dialog' | null;

/** Everything on the TV screen that has a notice. The list order breaks a tie inside one level. */
export const NOTICE_ORDER = [
  'panel',
  'permission-sheet',
  'permission-wait',
  'native-accept',
  'permission-result',
  'pairing',
  'other-tv',
  'toast',
  'tv-state',
  'wake',
  'slow',
  'permission-note',
  'phone-alone',
  'session',
  'pc-offer',
] as const;

export type NoticeId = (typeof NOTICE_ORDER)[number];

const LEVELS: readonly NoticeLevel[] = ['action', 'error', 'progress', 'info'];

interface Claim {
  readonly id: NoticeId;
  readonly content: () => NoticeClaim;
}

/**
 * The one place that decides which notice of the TV screen shows. Each owner claims its place with what it has to
 * say now, and the page draws only `current`: the most urgent level first, then `NOTICE_ORDER`. The others wait, and one
 * that stops being true meanwhile is never drawn. An open panel covers the screen, so its notice comes before any other.
 */
@Injectable({ providedIn: 'root' })
export class TvNoticeBoard {
  private readonly claims = signal<readonly Claim[]>([]);

  private readonly winner = computed<{ id: NoticeId; content: NoticeClaim } | null>(() => {
    let best: { id: NoticeId; content: NoticeClaim } | null = null;
    let bestRank = Infinity;
    for (const { id, content } of this.claims()) {
      const current = content();
      if (current === null) continue;
      const level = current === 'dialog' ? 'action' : current.level;
      const place = NOTICE_ORDER.indexOf(id);
      const rank = id === 'panel' ? -1 : LEVELS.indexOf(level) * NOTICE_ORDER.length + place;
      if (rank < bestRank) {
        best = { id, content: current };
        bestRank = rank;
      }
    }
    return best;
  });

  /** The notice to draw. */
  readonly current = computed<NoticeContent | null>(() => {
    const content = this.winner()?.content ?? null;
    return content === 'dialog' ? null : content;
  });
  /** The notice belongs to an open panel: it has to be drawn above it. */
  readonly overPanel = computed(() => this.winner()?.id === 'panel');

  private readonly appStrip = inject(SessionNoticeState);
  private readonly hosts = signal(0);
  /** The page draws the notice line. On a page without it, the owner of the claim draws the line itself. */
  readonly hosted = computed(() => this.hosts() > 0);

  /** The caller draws the notice line while it lives, and the app's own strip stays out (call it where `inject` works). */
  host(): void {
    this.appStrip.host();
    this.hosts.update((count) => count + 1);
    inject(DestroyRef).onDestroy(() => this.hosts.update((count) => count - 1));
  }

  /**
   * Takes part while the caller lives (call it where `inject` works). The answer is `true` while the caller may draw: it
   * won, or nobody has anything to say (so a notice on its way out is not cut short).
   */
  claim(id: NoticeId, content: () => NoticeClaim): Signal<boolean> {
    const claim: Claim = { id, content };
    this.claims.update((claims) => [...claims, claim]);
    inject(DestroyRef).onDestroy(() =>
      this.claims.update((claims) => claims.filter((other) => other !== claim)),
    );
    return computed(() => {
      const winner = this.winner();
      return winner === null || winner.id === id;
    });
  }
}
