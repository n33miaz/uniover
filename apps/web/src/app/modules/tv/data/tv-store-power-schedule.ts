import { computed, inject, signal } from '@angular/core';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { TvAccess } from './tv-access';
import { TvApi, type TvPowerSchedule } from './tv-api';
import { type TvFailure, describeFailure } from './tv-errors';
import { TvSelection } from './tv-selection';

/** What the timer needs from the store that owns it. */
export interface TvPowerScheduleHost {
  /** What the store holds still belongs to the account of the session. */
  readonly currentAccount: () => boolean;
  /** The store knows whose account it serves. */
  readonly identified: () => boolean;
  /** The server answers now. */
  readonly linked: () => boolean;
  /** The agent of the TV in use reads the TV before it turns it off. */
  readonly safePowerOff: () => boolean;
  /** Why the remote takes no command now. */
  readonly disabledReason: () => string | null;
  /** The failure of a command the account may not give. */
  readonly forbidden: () => TvFailure;
  /** Starts a call: checks the account and returns the epoch to check on the way back. */
  readonly begin: () => number;
  /** The answer still counts: neither the TV nor the account changed since `epoch`. */
  readonly live: (epoch: number) => boolean;
  /** The next number in the order of requests and events of the store. */
  readonly ticket: () => number;
}

/**
 * The timer the server keeps to turn the TV in use off: the active one, the last that ended, and the calls that read, save
 * and cancel it. An answer from a previous TV or account is dropped, and so is a reading asked before the latest change.
 *
 * Created by the store, in its injection context.
 */
export class TvStorePowerSchedule {
  private readonly api = inject(TvApi);
  private readonly access = inject(TvAccess);
  private readonly selection = inject(TvSelection);
  /** Tells the person when a command takes long. */
  private readonly slow = inject(SlowCommandWatch);

  private readonly _active = signal<TvPowerSchedule | null>(null);
  private readonly _last = signal<TvPowerSchedule | null>(null);
  private readonly loaded = signal(false);
  /** Number of the reading or change that counts now: a reading asked before it is already old. */
  private stamp = 0;

  constructor(private readonly host: TvPowerScheduleHost) {}

  readonly active = computed(() => (this.host.currentAccount() ? this._active() : null));
  readonly last = computed(() => (this.host.currentAccount() ? this._last() : null));
  /** The server can keep a timer for the TV in use. */
  readonly available = computed(
    () =>
      this.loaded() &&
      this.access.power() &&
      this.host.safePowerOff() &&
      this.selection.selected()?.online === true &&
      this.host.linked(),
  );

  async refresh(): Promise<void> {
    const epoch = this.host.begin();
    if (!this.access.power() || !this.host.identified() || !this.host.linked()) return;
    const asked = this.host.ticket();
    try {
      const response = await this.api.powerSchedule();
      if (this.host.live(epoch) && asked > this.stamp) {
        this.stamp = asked;
        this._active.set(response.active);
        this._last.set(response.last);
        this.loaded.set(true);
      }
    } catch {
      // The sheet still turns the TV off now; the next opening tries to read again.
    }
  }

  async save(dueAtUtc: string, timeZone: string): Promise<TvFailure | null> {
    const epoch = this.host.begin();
    if (!this.access.power()) return this.host.forbidden();
    if (!this.available() || !this.host.identified())
      return {
        kind: 'agent-offline',
        message: this.host.disabledReason() ?? '',
        retryAfterSeconds: null,
        help: 'pc-off',
      };
    const done = this.slow.begin('tv');
    try {
      const saved = await this.api.savePowerSchedule(
        dueAtUtc,
        timeZone,
        this._active()?.version ?? null,
      );
      if (this.host.live(epoch)) this.change(saved);
      return null;
    } catch (error) {
      return await this.failure(error, epoch);
    } finally {
      done();
    }
  }

  async cancel(): Promise<TvFailure | null> {
    const epoch = this.host.begin();
    if (!this.access.power()) return this.host.forbidden();
    const active = this._active();
    if (!active) return null;
    const done = this.slow.begin('tv');
    try {
      await this.api.cancelPowerSchedule(active.version);
      if (this.host.live(epoch)) this.change(null);
      return null;
    } catch (error) {
      return await this.failure(error, epoch);
    } finally {
      done();
    }
  }

  /** The TV or the account changed: nothing of the previous one stays. */
  forget(): void {
    this._active.set(null);
    this._last.set(null);
    this.loaded.set(false);
  }

  /** The timer changed in the server: reads it again before answering, so that the next try is about what the screen shows. */
  private async failure(error: unknown, epoch: number): Promise<TvFailure> {
    const failure = describeFailure(error);
    if (failure.kind === 'schedule-changed' && this.host.live(epoch)) await this.refresh();
    return failure;
  }

  /** The server confirmed the change: no reading asked before this answer undoes it. */
  private change(active: TvPowerSchedule | null): void {
    this.stamp = this.host.ticket();
    this._active.set(active);
  }
}
