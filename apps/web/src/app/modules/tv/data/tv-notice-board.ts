import { DestroyRef, Injectable, Signal, computed, inject, signal } from '@angular/core';

/** How much a notice asks of the person, from the most to the least urgent. */
export type NoticeLevel = 'action' | 'error' | 'progress' | 'info';

/** Everything on the TV screen that draws a notice. The list order breaks a tie inside one level. */
export const NOTICE_ORDER = [
  'panel',
  'permission-sheet',
  'permission-wait',
  'pairing',
  'other-tv',
  'toast',
  'tv-state',
  'wake',
  'slow',
  'permission-note',
] as const;

export type NoticeId = (typeof NOTICE_ORDER)[number];

const LEVELS: readonly NoticeLevel[] = ['action', 'error', 'progress', 'info'];

interface Claim {
  readonly id: NoticeId;
  /** `null` while there is nothing to say. */
  readonly level: () => NoticeLevel | null;
}

/**
 * The one place that decides which notice of the TV screen shows. Each owner claims its place with the level of what it
 * has to say now, and only the winner draws: the most urgent level first, then `NOTICE_ORDER`. The others wait, and one
 * that stops being true meanwhile is never drawn. An open panel covers the screen, so its notice comes before any other.
 */
@Injectable({ providedIn: 'root' })
export class TvNoticeBoard {
  private readonly claims = signal<readonly Claim[]>([]);

  private readonly winner = computed<NoticeId | null>(() => {
    let best: NoticeId | null = null;
    let bestRank = Infinity;
    for (const { id, level } of this.claims()) {
      const current = level();
      if (current === null) continue;
      const place = NOTICE_ORDER.indexOf(id);
      const rank = id === 'panel' ? -1 : LEVELS.indexOf(current) * NOTICE_ORDER.length + place;
      if (rank < bestRank) {
        best = id;
        bestRank = rank;
      }
    }
    return best;
  });

  /**
   * Takes part while the caller lives (call it where `inject` works). The answer is `true` while the caller may draw: it
   * won, or nobody has anything to say (so a notice on its way out is not cut short).
   */
  claim(id: NoticeId, level: () => NoticeLevel | null): Signal<boolean> {
    const claim: Claim = { id, level };
    this.claims.update((claims) => [...claims, claim]);
    inject(DestroyRef).onDestroy(() =>
      this.claims.update((claims) => claims.filter((other) => other !== claim)),
    );
    return computed(() => {
      const winner = this.winner();
      return winner === null || winner === id;
    });
  }
}
