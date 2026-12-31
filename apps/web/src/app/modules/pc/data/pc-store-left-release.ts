import { inject } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { SessionState } from '../../../core/session/session-state';
import { PcApi } from './pc-api';
import type { PcStoreDrag } from './pc-store-drag';
import { UP_RETRY_BACKOFF_MS, pause } from './pc-store-held-keys';
import type { PcHoldableKey } from './pc-types';

/** What the releases on a left PC need from the store that owns them. */
export interface PcStoreLeftReleaseHost {
  /** The account and the PC the state of the store belongs to. */
  readonly account: () => string;
  /** The PC in use, or `null`. */
  readonly inUse: () => string | null;
  /** The modifiers held, or that may be pressed on the PC. */
  readonly heldKeys: () => readonly PcHoldableKey[];
  /** What already left through the input queue. */
  readonly inputTail: () => Promise<unknown>;
  /** The left button: whether it may be held and what already left for it. */
  readonly drag: () => Pick<PcStoreDrag, 'mayBeHeld' | 'tail'>;
}

/**
 * The releases of `PcStore` on a PC the person left, sent to it by name.
 *
 * Created by the store, in its injection context.
 */
export class PcStoreLeftRelease {
  private readonly api = inject(PcApi);
  private readonly choice = inject(PcChoice);
  private readonly session = inject(SessionState);

  constructor(private readonly host: PcStoreLeftReleaseHost) {}

  /**
   * The person is moving to another PC: what this one holds is released on it, by name, after what already left for it. Runs
   * before the choice moves; the promise lets the change wait a moment for the releases.
   */
  releaseHeld(): Promise<unknown> | undefined {
    const pc = this.host.inUse();
    if (pc === null || this.host.account() !== this.choice.scope()) return undefined;
    const options = { keepalive: true, pc };
    const releases = this.host
      .heldKeys()
      .map((key) =>
        this.host.inputTail().then(() => this.releaseLeft(() => this.api.keyRelease(key, options))),
      );
    const drag = this.host.drag();
    if (drag.mayBeHeld) {
      releases.push(
        drag.tail.then(() => this.releaseLeft(() => this.api.click('LEFT', 'UP', options))),
      );
    }
    return releases.length > 0 ? Promise.all(releases) : undefined;
  }

  /** For a press that may land after its PC was left: the returned function releases it there, and only in that case. */
  lateRelease(up: (pc: string) => Promise<void>): () => void {
    const pc = this.host.inUse();
    const scope = this.choice.scope();
    const person = this.session.accountId();
    return () => {
      if (pc === null || this.choice.scope() === scope || this.session.accountId() !== person)
        return;
      void this.releaseLeft(() => up(pc));
    };
  }

  /** Repeats a release for the PC that was left, with no notice, while the person is the same. Never throws. */
  private async releaseLeft(up: () => Promise<void>): Promise<void> {
    const person = this.session.accountId();
    for (const wait of [0, ...UP_RETRY_BACKOFF_MS]) {
      if (wait > 0) await pause(wait);
      if (this.session.accountId() !== person) return;
      try {
        await up();
        return;
      } catch {
        // The PC being left may be off; its agent lets go by itself.
      }
    }
  }
}
