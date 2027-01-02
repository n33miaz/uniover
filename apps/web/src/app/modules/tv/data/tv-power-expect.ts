import { computed, effect, inject, signal, untracked } from '@angular/core';
import { TV_CONFIG } from './tv-config';
import { wantsTurnOn } from './tv-status';
import type { TvStatus } from './tv-store-status';
import type { TvState } from './tv-types';

/** What a power tap asked for, while the TV did not show it yet. It is never a confirmed state. */
export type TvExpectedPower = 'on' | 'off';

/** The TV is off or in standby, as far as the screen knows: not the Sleep Mode, which is a TV that is on. */
export function tvLooksOff(
  status: TvStatus,
  link: TvState['link'],
  power: TvState['power'] | undefined,
): boolean {
  return status === 'tv-off' || (status === 'hot' && wantsTurnOn(status, link ?? null, power));
}

/** States that say on their own why nothing will come of the tap. */
const ENDED_BY: ReadonlySet<TvStatus> = new Set<TvStatus>([
  'offline',
  'pc-off',
  'agent-off',
  'unconfigured',
  'not-paired',
]);

/** What the expectation needs from the store that owns it. */
export interface TvPowerExpectationHost {
  readonly currentAccount: () => boolean;
  /** The true status and state: the expectation never changes them. */
  readonly status: () => TvStatus;
  readonly state: () => TvState | null;
  /** The phone is still turning the TV on, and it will tell how that ends. */
  readonly phoneTurningOn: () => boolean;
  /** Reads the state again, if the page is visible. */
  readonly reread: () => void;
  /** The TV did not obey in time. */
  readonly unanswered: () => void;
}

/**
 * What the screen may show between a power tap and the answer of the TV. The state that shows what was asked ends it at
 * once; one that only repeats what was known before the tap does not, since the TV takes seconds to obey. Without any, it
 * ends by time and the screen is again the last true state.
 *
 * Created by the store, in its injection context.
 */
export class TvPowerExpectation {
  private readonly config = inject(TV_CONFIG);
  private readonly asked = signal<TvExpectedPower | null>(null);
  private confirmed = false;
  /** The TV already answered without telling its power at the tap: the same again is no news. */
  private hidden = false;
  /** The TV already said "off" at the tap to turn it off (Sleep Mode): only another state is news. */
  private dark = false;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private rereads: ReturnType<typeof setInterval> | undefined;

  readonly current = computed<TvExpectedPower | null>(() => {
    const asked = this.asked();
    return asked !== null && !this.settledBy(asked) ? asked : null;
  });

  constructor(private readonly host: TvPowerExpectationHost) {
    effect(() => {
      if (this.asked() !== null && this.current() === null) untracked(() => this.end());
    });
  }

  begin(asked: TvExpectedPower): void {
    this.end();
    this.hidden = this.host.status() === 'hot' && this.host.state()?.power === 'unknown';
    this.dark = this.host.status() === 'hot' && this.host.state()?.power === 'off';
    this.asked.set(asked);
    const wait = asked === 'on' ? this.config.powerOnExpectMs : this.config.powerOffExpectMs;
    this.deadline = setTimeout(() => this.expire(asked), wait);
    this.rereads = setInterval(() => this.host.reread(), this.config.powerRereadMs);
  }

  /** The agent says that the TV obeyed: only the state is still on its way, so its delay is nobody's failure. */
  confirm(asked: TvExpectedPower): void {
    if (this.asked() === asked) this.confirmed = true;
  }

  /** A tap was not answered yet: another one must wait. */
  get waiting(): boolean {
    return this.current() !== null && !this.confirmed;
  }

  /** `asked`: only if that is what it waits for, since an answer may come after the opposite tap. */
  end(asked = this.asked()): void {
    if (this.asked() !== asked) return;
    clearTimeout(this.deadline);
    clearInterval(this.rereads);
    this.confirmed = false;
    this.asked.set(null);
  }

  private expire(asked: TvExpectedPower): void {
    // The phone has its own limit, and the PC may still be asked after it: the wait goes on with no gap.
    if (asked === 'on' && this.current() !== null && this.host.phoneTurningOn()) {
      this.deadline = setTimeout(() => this.expire(asked), this.config.powerRereadMs);
      return;
    }
    // A TV that left the network after "turn off" did answer, in its way.
    const left = asked === 'off' && this.host.status() === 'tv-unreachable';
    const silent = this.current() === null || this.confirmed || left;
    this.end();
    if (!silent) this.host.unanswered();
  }

  private settledBy(asked: TvExpectedPower): boolean {
    const status = this.host.status();
    if (!this.host.currentAccount() || ENDED_BY.has(status)) return true;
    const power = this.host.state()?.power;
    return asked === 'on'
      ? status === 'hot' && (power === 'on' || (power !== 'off' && !this.hidden))
      : status === 'tv-off' ||
          (power === 'off' && (!this.dark || this.host.state()?.link === 'tv_standby'));
  }
}
