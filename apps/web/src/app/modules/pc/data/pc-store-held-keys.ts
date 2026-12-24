import { inject, signal } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcApi } from './pc-api';
import { CANCELLED, pcFailureOf, type PcFailure } from './pc-failure';
import type { PcHoldableKey } from './pc-types';

/**
 * Waits between the attempts to release the mouse button or a modifier when releasing was the goal (leaving the screen, hiding
 * the page) and the `UP` did not get through: the first attempt is immediate, and there is one more for each item here.
 */
export const UP_RETRY_BACKOFF_MS: readonly number[] = [300, 1_000];

/** A request that gave up because the account or the PC changed: not a failure of the PC, and nobody sees it. */
export class AccountChanged extends Error {}

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What the held modifiers need from the store that owns them. */
export interface PcStoreHeldKeysHost {
  readonly canSend: () => boolean;
  /** Why nothing can be sent now. */
  readonly blocked: () => PcFailure;
  /** The account and the PC the state of the store belongs to. */
  readonly account: () => string;
  /** Drops what belonged to the previous account or PC, if it changed. */
  readonly syncAccount: () => void;
  /** Throws `AccountChanged` if `owner` is no longer the account and the PC in use. */
  readonly assertAccount: (owner: string | null) => void;
  /** The screen is open and visible: someone is there to release what is held now. */
  readonly attended: () => boolean;
  /** Sends a request now, with the notice on the screen if it fails. */
  readonly run: (call: () => Promise<void>) => Promise<PcFailure | null>;
  /** Puts a request in the input queue of the store, in the order of the touches. */
  readonly queueInput: (call: () => Promise<void>) => Promise<PcFailure | null>;
  /** Waits, up to a limit, for what already left through the input queue. */
  readonly drainInput: () => Promise<unknown>;
  /** For a press that may land after its PC was left: the returned function releases it there, and only in that case. */
  readonly lateRelease: (up: (pc: string) => Promise<void>) => () => void;
  /** What is held changed: turns the heartbeat on or off. */
  readonly changed: () => void;
}

/**
 * The modifiers held on the PC for `PcStore`: the press, the release and its retries.
 *
 * Created by the store, in its injection context.
 */
export class PcStoreHeldKeys {
  private readonly api = inject(PcApi);
  private readonly choice = inject(PcChoice);

  constructor(private readonly host: PcStoreHeldKeysHost) {}

  /** The modifiers the screen held and has not released yet, or that may be pressed on the PC. */
  readonly held = signal<readonly PcHoldableKey[]>([]);
  /** A modifier was held when the account changed: the next `UP` asked was for it, and does not go to the PC of the new account. */
  private ofOtherAccount = false;

  /**
   * Holds a modifier (the Alt of Alt+Tab) until `release`. It enters the input queue, in the order of the touches. The key counts
   * as held from here on: if the answer is lost the `DOWN` may have arrived, and the safe way out is to release. If the request
   * did not even leave (the queue was cancelled), it goes back to not being held.
   */
  async hold(key: PcHoldableKey): Promise<PcFailure | null> {
    this.host.syncAccount();
    if (!this.host.canSend()) return this.host.blocked();
    if (this.held().includes(key)) return null;
    // Without the screen (it left the module or hid the page) nobody releases what is held now.
    if (!this.host.attended()) return CANCELLED;
    this.ofOtherAccount = false;
    const asked = this.host.account();
    this.setHeld(key, true);
    let skipped = false;
    const failure = await this.host.queueInput(() => {
      // The `DOWN` waited in the queue: if meanwhile the screen left, the page was hidden, the account changed or the key was
      // released (the release of leaving and hiding went ahead of it), it no longer goes, so Alt never gets stuck on the PC.
      if (!this.host.attended() || this.choice.scope() !== asked || !this.held().includes(key)) {
        skipped = true;
        return Promise.resolve();
      }
      const down = this.api.key(key, [], { action: 'DOWN' });
      // The wait for the `DOWN` has a deadline (and the release waits only a moment for it), but the real request goes on: when
      // it ends, if the key was already released (the `UP` may have overtaken it) or the result is uncertain, release again.
      const releaseLeft = this.host.lateRelease((pc) => this.api.keyRelease(key, { pc }));
      const settled = () => {
        this.afterDown(key, asked);
        releaseLeft();
      };
      down.then(settled, settled);
      return down;
    });
    if (skipped) return CANCELLED;
    if (this.choice.scope() !== asked) return failure;
    if (failure === CANCELLED) this.setHeld(key, false);
    else if (failure !== null) void this.release(key, { persistent: true });
    return failure;
  }

  /**
   * Releases a modifier. The `UP` always leaves, even if the key is not listed as held (an extra `UP` is harmless, and the state
   * here may be wrong); only a change of account spares it (the key was on the PC of the other account). It has its own route and
   * path: it never goes through the input queue (a failure there does not cancel it) and works even with the PC marked as
   * disconnected. It waits a moment for what already left (so as not to overtake its own `DOWN`) and leaves anyway. With
   * `persistent` (nobody else will try: the screen was left) it repeats on failure and, if nothing gets through, gives up on the
   * state: the agent releases what stays 30 s without commands.
   */
  async release(
    key: PcHoldableKey,
    options: { readonly persistent?: boolean } = {},
  ): Promise<PcFailure | null> {
    this.host.syncAccount();
    if (this.ofOtherAccount) {
      // The key was on the PC of the previous account: the `UP` does not go to this one (the agent there releases by itself).
      this.ofOtherAccount = false;
      return null;
    }
    const asked = this.host.account();
    await this.host.drainInput();
    if (this.choice.scope() !== asked) return CANCELLED;
    const failure = options.persistent
      ? await this.upWithRetry(key, asked, UP_RETRY_BACKOFF_MS.length + 1)
      : await this.host.run(() => this.upRequest(key, asked));
    if (this.choice.scope() === asked && (failure === null || options.persistent)) {
      this.setHeld(key, false);
    }
    return failure;
  }

  /** Releases everything that is held (leaving the screen, the finger left). */
  async releaseAll(options: { readonly persistent?: boolean } = {}): Promise<void> {
    await Promise.all(this.held().map((key) => this.release(key, options)));
  }

  /** The page is going away: each modifier leaves right now with its own `keepalive` (nothing waits for the input queue). */
  releaseOnHide(): void {
    for (const key of this.held()) {
      void this.upNowKeepalive(key).then((ok) => {
        if (ok) this.setHeld(key, false);
      });
    }
  }

  /** Forgets what was held, sending nothing (the PC is gone, the account changed, or nobody else will release it). */
  drop(): void {
    if (this.held().length === 0) return;
    this.held.set([]);
    this.host.changed();
  }

  /** The account or the PC changed: what was held was on the previous one, and its agent releases it by itself. */
  discard(): void {
    if (this.held().length > 0) this.ofOtherAccount = true;
    this.drop();
  }

  /**
   * The real `DOWN` ended (well or badly). If the key is no longer listed as held, the `UP` that released it may have reached the
   * PC first, and Alt would get stuck: an extra `UP`, which is harmless, solves it. If it is still listed, whoever releases it
   * comes after this request, in the right order.
   */
  private afterDown(key: PcHoldableKey, owner: string | null): void {
    if (this.choice.scope() !== owner || this.held().includes(key)) return;
    void this.upWithRetry(key, owner, UP_RETRY_BACKOFF_MS.length + 1);
  }

  /** The `UP` of a modifier, only if the account that held it is still the one in use (or it would go to someone else's PC). */
  private upRequest(key: PcHoldableKey, owner: string | null, keepalive = false): Promise<void> {
    this.host.assertAccount(owner);
    return keepalive ? this.api.keyRelease(key, { keepalive: true }) : this.api.keyRelease(key);
  }

  /** Tries the `UP` up to `attempts` times, with no notice; returns the last failure or `null`. Never throws. */
  private async upWithRetry(
    key: PcHoldableKey,
    owner: string | null,
    attempts: number,
  ): Promise<PcFailure | null> {
    let failure: PcFailure | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        await pause(UP_RETRY_BACKOFF_MS[attempt - 1] ?? 0);
        if (this.choice.scope() !== owner) return failure;
      }
      try {
        await this.upRequest(key, owner);
        return null;
      } catch (error) {
        if (error instanceof AccountChanged) return CANCELLED;
        failure = pcFailureOf(error);
      }
    }
    return failure;
  }

  /** An `UP` with `keepalive`, outside any queue (the page is going away); returns whether it got through. Never throws. */
  private async upNowKeepalive(key: PcHoldableKey): Promise<boolean> {
    try {
      await this.api.keyRelease(key, { keepalive: true });
      return true;
    } catch {
      return false;
    }
  }

  private setHeld(key: PcHoldableKey, held: boolean): void {
    const current = this.held();
    if (held === current.includes(key)) return;
    this.held.set(held ? [...current, key] : current.filter((item) => item !== key));
    this.host.changed();
  }
}
