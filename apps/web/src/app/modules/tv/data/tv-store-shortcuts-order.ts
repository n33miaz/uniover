import { inject } from '@angular/core';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { TvApi } from './tv-api';
import type { TvShortcut } from './tv-types';

/** What sending an order needs from the shortcuts that own it. */
export interface TvStoreShortcutsOrderHost {
  /** Starts a call: checks the account and returns the epoch to check on the way back. */
  readonly begin: () => number;
  /** The answer still counts: neither the TV nor the account changed since `epoch`. */
  readonly live: (epoch: number) => boolean;
  /** Puts a list on the screen and keeps it on the device. */
  readonly apply: (list: TvShortcut[]) => void;
  /** Reads the list from the server again. */
  readonly resync: () => void;
  /** The server refused the order `ids`, and the list is already back to what it was. */
  readonly reorderFailed: (error: unknown, ids: readonly string[]) => void;
}

/**
 * The order of the shortcuts on its way to the server: taps in a row become one request at a time, a list that comes
 * meanwhile waits, and a refusal goes back to the last confirmed list.
 *
 * Created by the shortcuts of the store, in the injection context of the store.
 */
export class TvStoreShortcutsOrder {
  private readonly api = inject(TvApi);
  /** Tells the person when a command takes long. */
  private readonly slow = inject(SlowCommandWatch);
  /** The last list the server confirmed, kept while a new order is not confirmed (the list goes back to it if refused). */
  private reorderBase: TvShortcut[] | null = null;
  /** The newest order asked and not sent yet: taps in a row become one request, always with the last order. */
  private reorderWanted: string[] | null = null;
  /** The request in progress; whoever asks for another order meanwhile joins it. */
  private reorderRun: Promise<boolean> | null = null;
  /** The list that came from the server during the request: applied right away, the screen would blink back one step. */
  private held: TvShortcut[] | null = null;

  constructor(private readonly host: TvStoreShortcutsOrderHost) {}

  /** Keeps a list from the server for the end of the request in progress; `false` when there is none. */
  hold(list: TvShortcut[]): boolean {
    if (!this.reorderRun) return false;
    this.held = list;
    return true;
  }

  /** The TV or the account changed: nothing of the previous one stays. */
  forget(): void {
    this.reorderBase = null;
    this.reorderWanted = null;
    this.reorderRun = null;
    this.held = null;
  }

  /** Shows `next` (the list `current` in the order `ids`) right away and sends the order. */
  send(current: TvShortcut[], next: TvShortcut[], ids: readonly string[]): Promise<boolean> {
    this.reorderBase ??= current;
    this.reorderWanted = [...ids];
    this.host.apply(next);
    this.reorderRun ??= this.runReorder();
    return this.reorderRun;
  }

  private async runReorder(): Promise<boolean> {
    const epoch = this.host.begin();
    const done = this.slow.begin('tv');
    let sent: readonly string[] = [];
    try {
      while (this.reorderWanted) {
        const ids = this.reorderWanted;
        sent = ids;
        this.reorderWanted = null;
        const confirmedNow = await this.api.reorderShortcuts(ids);
        // The TV changed meanwhile: the confirmed order is of the other one, and `forget` already cleared this state.
        if (!this.host.live(epoch)) return false;
        this.reorderBase = confirmedNow;
      }
      // All confirmed: the list the server returned (renumbered by it) is the one that counts. Nothing is awaited from here
      // to the end, so no new request gets in between.
      const confirmed = this.reorderBase;
      const held = this.held;
      this.reorderBase = null;
      this.held = null;
      if (confirmed) this.host.apply(confirmed);
      // What came during the request only matters if it differs from what was just confirmed (another change, by the agent
      // or by the owner, crossed with it): then the right list is read again.
      if (confirmed && held && !sameShortcuts(held, confirmed)) this.host.resync();
      return true;
    } catch (error) {
      if (!this.host.live(epoch)) return false;
      const base = this.reorderBase;
      this.reorderBase = null;
      this.reorderWanted = null;
      this.held = null;
      if (base) this.host.apply(base);
      this.host.reorderFailed(error, sent);
      this.host.resync();
      return false;
    } finally {
      done();
      // After a change of TV `reorderRun` is of another run (or of none): only the run of the current TV clears it.
      if (this.host.live(epoch)) this.reorderRun = null;
    }
  }
}

/** Both lists say the same, shortcut by shortcut and in the same order. */
function sameShortcuts(a: readonly TvShortcut[], b: readonly TvShortcut[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.id === other.id &&
        item.position === other.position &&
        item.enabled === other.enabled &&
        item.installed === other.installed &&
        item.customLabel === other.customLabel &&
        item.tvLabel === other.tvLabel &&
        item.iconDataUri === other.iconDataUri
      );
    })
  );
}
