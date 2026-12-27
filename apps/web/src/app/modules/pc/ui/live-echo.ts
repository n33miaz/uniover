import { signal } from '@angular/core';
import type { PcSystem } from '../../../core/modules/pc-availability';
import { ECHO_LINGER_MS, TypedEcho, type EchoSegment } from '../input/typed-echo';

/** What the screen shows of the typing session. Memory only: what was typed may be a password. */
export class LiveEcho {
  private readonly typed: TypedEcho;
  private readonly segments = signal<readonly EchoSegment[]>([]);
  private readonly fresh = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** The end of what was typed, as runs of text and keys. */
  readonly view = this.segments.asReadonly();
  /** Something was typed a moment ago: the echo is on show. */
  readonly lingering = this.fresh.asReadonly();

  constructor(system: () => PcSystem | undefined) {
    this.typed = new TypedEcho(system);
  }

  /** Notes what has just gone to the PC and starts the linger time over. */
  record(apply: (echo: TypedEcho) => void): void {
    apply(this.typed);
    this.segments.set(this.typed.view());
    this.fresh.set(true);
    this.stop();
    this.timer = setTimeout(() => this.fresh.set(false), ECHO_LINGER_MS);
  }

  clear(): void {
    this.stop();
    this.fresh.set(false);
    this.typed.clear();
    this.segments.set(this.typed.view());
  }

  /** Drops the pending linger timer. */
  stop(): void {
    clearTimeout(this.timer);
  }
}
