import { inject } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { QUIET_DROP_MS } from '../../../core/status/quiet-drop';
import {
  PointerAccelerator,
  ScrollAccelerator,
  accelerationFor,
  scrollGainFor,
} from '../input/pc-acceleration';
import { DEFAULT_BATCHER, PointerBatch, PointerBatcher } from '../input/pointer-batcher';
import { PcApi } from './pc-api';
import { DIRECT_POINTER_INTERVAL_MS, PcDirect } from './pc-direct';
import { PcFailure, pcFailureOf } from './pc-failure';
import { PcPrefs } from './pc-prefs';
import { clampZoomSteps } from './pc-types';

/**
 * The click and the press of the button wait for the moves that already left for up to this long. Past it, the click (or the
 * press) is given up with a notice: sent late it would land on the wrong target, or become a double click if the person
 * touched again.
 */
export const MOVE_SETTLE_MS = 1_500;

/**
 * How much pinch zoom waits to leave (a slow network): what goes past this is cut. A pinch from end to end is about 8 steps,
 * and zoom that still left long after the fingers did would be too much zoom.
 */
export const MAX_PENDING_ZOOM_STEPS = 36;

/** What a moving finger meets while the server is being replaced: the next move tries again by itself. */
const PASSING_FAILURES: ReadonlySet<PcFailure['kind']> = new Set([
  'network',
  'reconnecting',
  'unavailable',
]);

/** What the pointer needs from the store that owns it. */
export interface PcStorePointerHost {
  readonly canSend: () => boolean;
  /** The agent knows the pinch zoom (`pc.pointer.zoom.v1`). */
  readonly supportsZoom: () => boolean;
  /** The account and PC (`PcChoice.scope`) the state of the store belongs to. */
  readonly account: () => string | null;
  /** Drops what belonged to the previous account or PC, if it changed. */
  readonly syncAccount: () => void;
  /** Puts a request in the input queue of the store, in the order of the touches. */
  readonly queueInput: (call: () => Promise<void>) => Promise<PcFailure | null>;
  /** A move got through. */
  readonly moved: () => void;
  /** A move failed; `quiet` says it is not worth a notice yet. */
  readonly failed: (failure: PcFailure, quiet: boolean) => void;
}

/**
 * The pointer of the PC for `PcStore`: acceleration, batching of the moves and the scroll, and the pinch zoom.
 *
 * Created by the store, in its injection context.
 */
export class PcStorePointer {
  private readonly api = inject(PcApi);
  private readonly direct = inject(PcDirect);
  private readonly choice = inject(PcChoice);
  private readonly prefs = inject(PcPrefs);

  constructor(private readonly host: PcStorePointerHost) {}

  /** The moves in a row that did not get through: when the first and the last one failed. */
  private moveDrop: { readonly since: number; last: number } | null = null;
  private readonly accelerator = new PointerAccelerator();
  private readonly scroller = new ScrollAccelerator();
  /**
   * The batcher of the movement. Through the cloud each request costs a round trip and has a rate ceiling, so it batches at
   * about 30 a second; through the direct channel there is no cost per request, and a frame of the finger (60 to 120 a second)
   * does not need to wait 32 ms: the interval drops to {@link DIRECT_POINTER_INTERVAL_MS}.
   */
  private readonly batcher = new PointerBatcher(
    (batch) => this.send(batch),
    DEFAULT_BATCHER,
    undefined,
    () => (this.direct.canUse() ? DIRECT_POINTER_INTERVAL_MS : DEFAULT_BATCHER.minIntervalMs),
  );
  /** Pinch zoom waiting to leave (signed steps); one request at a time, the rest adds up here. */
  private zoomPending = 0;
  private zoomRunning = false;

  /** A request with movement is on its way or waiting. */
  get busy(): boolean {
    return this.batcher.busy;
  }

  /** Keeps the movement made from now on until `resume`. */
  hold(): void {
    this.batcher.hold();
  }

  resume(): void {
    this.batcher.resume();
  }

  /** A new finger landed: it does not inherit the fraction of a pixel of the previous one. */
  beginGesture(): void {
    this.host.syncAccount();
    this.accelerator.reset();
    this.scroller.reset();
  }

  /** The finger left: sends what was still waiting, so the pointer stops where the finger stopped. */
  endGesture(): void {
    void this.batcher.drain();
  }

  move(dx: number, dy: number, elapsedMs: number): void {
    this.host.syncAccount();
    if (!this.host.canSend()) return;
    const step = this.accelerator.apply(
      dx,
      dy,
      elapsedMs,
      accelerationFor(this.prefs.sensitivity(), this.prefs.pointerAcceleration()),
    );
    if (step.dx !== 0 || step.dy !== 0) this.batcher.addMove(step.dx, step.dy);
  }

  scroll(dx: number, dy: number, elapsedMs: number): void {
    this.host.syncAccount();
    if (!this.host.canSend()) return;
    const wheel = this.scroller.apply(
      dx,
      dy,
      elapsedMs,
      this.prefs.invertScroll(),
      scrollGainFor(this.prefs.scrollSensitivity()),
    );
    if (wheel.scrollX !== 0 || wheel.scrollY !== 0) {
      this.batcher.addScroll(wheel.scrollX, wheel.scrollY);
    }
  }

  zoom(steps: number): void {
    this.host.syncAccount();
    if (!this.host.canSend() || !this.host.supportsZoom() || !Number.isFinite(steps)) return;
    const whole = Math.trunc(steps);
    if (whole === 0) return;
    this.zoomPending = Math.max(
      -MAX_PENDING_ZOOM_STEPS,
      Math.min(MAX_PENDING_ZOOM_STEPS, this.zoomPending + whole),
    );
    if (!this.zoomRunning) void this.runZoom();
  }

  /**
   * Sends what was waiting and waits only for the movement requests that exist now, for up to `limit`. Returns `false` if the
   * time ran out first (a stuck movement request).
   */
  async settle(limit = MOVE_SETTLE_MS): Promise<boolean> {
    // With the direct channel in use the movement has no HTTP to wait for: the click carries the total of the pointer and what
    // the finger moved leaves now. Waiting here would only delay the touch (and give it up for no reason if the phone loop stalled).
    if (this.direct.canUse()) {
      this.batcher.flush();
      return true;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUp = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), limit);
    });
    try {
      return await Promise.race([this.batcher.settleNow().then(() => true), giveUp]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The account or the PC changed: what was waiting belonged to the previous one. */
  discard(): void {
    this.zoomPending = 0;
    this.batcher.discard();
    this.accelerator.reset();
    this.scroller.reset();
    this.moveDrop = null;
  }

  private async runZoom(): Promise<void> {
    this.zoomRunning = true;
    try {
      while (this.zoomPending !== 0 && this.host.canSend()) {
        const asked = this.choice.scope();
        const failure = await this.host.queueInput(() => {
          // The steps are taken when leaving (not when entering the queue): what added up while waiting goes along.
          const steps = clampZoomSteps(this.zoomPending);
          this.zoomPending -= steps;
          return steps === 0 ? Promise.resolve() : this.api.zoom(steps);
        });
        this.host.syncAccount(); // what waited for the previous PC is dropped; what is left was asked on the current one
        // It failed (or was cancelled): the rest does not go; late zoom would be blind zoom.
        if (failure !== null && this.choice.scope() === asked) return;
      }
    } finally {
      this.zoomPending = 0;
      this.zoomRunning = false;
    }
  }

  private async send(batch: PointerBatch): Promise<boolean> {
    // A move scheduled by one account does not leave after the tab became another one.
    if (this.choice.scope() !== this.host.account()) {
      this.host.syncAccount();
      return false;
    }
    const asked = this.host.account();
    try {
      await this.api.pointer(batch.dx, batch.dy, batch.scrollX, batch.scrollY, batch.seq);
      this.moveDrop = null;
      if (this.choice.scope() === asked) this.host.moved();
      return true;
    } catch (error) {
      if (this.choice.scope() !== asked) return false;
      const failure = pcFailureOf(error);
      this.host.failed(failure, this.isQuietDrop(failure));
      return false;
    }
  }

  /** A move that failed for a passing reason says nothing for {@link QUIET_DROP_MS}: nothing the person asked for was lost. */
  private isQuietDrop(failure: PcFailure): boolean {
    if (!PASSING_FAILURES.has(failure.kind)) return false;
    const now = Date.now();
    if (this.moveDrop === null || now - this.moveDrop.last >= QUIET_DROP_MS) {
      this.moveDrop = { since: now, last: now };
    }
    this.moveDrop.last = now;
    return now - this.moveDrop.since < QUIET_DROP_MS;
  }
}
