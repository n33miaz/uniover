import { computed, effect, signal, untracked } from '@angular/core';
import type { TvStatus } from './tv-store-status';
import type { TvLinkState, TvState } from './tv-types';

/** What the doubt needs from the store that owns it. */
export interface TvPowerDoubtHost {
  readonly currentAccount: () => boolean;
  readonly status: () => TvStatus;
  readonly state: () => TvState | null;
  readonly link: () => TvLinkState | null;
}

/**
 * A person asked to turn the TV on and nothing said that it is: the TV answers, but an answer is no proof of a screen that
 * is on. It lasts until the TV says so, or obeys a key. Without such a request a TV that hides its power is never in doubt.
 *
 * Created by the store, in its injection context.
 */
export class TvPowerDoubt {
  private readonly asked = signal<number | null>(null);
  private requests = 0;

  /** The TV answers and its own word leaves the request open. Standby and the Sleep Mode are words of the TV. */
  readonly current = computed(() => {
    if (this.asked() === null || !this.host.currentAccount()) return false;
    const power = this.host.state()?.power;
    const link = this.host.link();
    const told = power === 'off' && (link === 'tv_standby' || link === 'tv_sleep');
    return this.host.status() === 'hot' && power !== 'on' && !told;
  });

  constructor(private readonly host: TvPowerDoubtHost) {
    effect(() => {
      const on = this.host.status() === 'hot' && this.host.state()?.power === 'on';
      if (this.asked() !== null && on) untracked(() => this.end());
    });
  }

  begin(): void {
    this.asked.set(++this.requests);
  }

  /** The request in doubt now, for an answer that comes later to end that one and no other. */
  get request(): number | null {
    return this.asked();
  }

  end(request = this.asked()): void {
    if (this.asked() === request) this.asked.set(null);
  }
}
