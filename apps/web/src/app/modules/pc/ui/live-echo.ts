import { signal } from '@angular/core';
import type { PcSystem } from '../../../core/modules/pc-availability';
import { ECHO_LINGER_MS, TypedEcho, type EchoSegment } from '../input/typed-echo';

type Entry = (echo: TypedEcho) => void;

/** What the screen shows of the typing session. Memory only: what was typed may be a password. */
export class LiveEcho {
  private readonly typed: TypedEcho;
  private readonly segments = signal<readonly EchoSegment[]>([]);
  private readonly fresh = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** A text on its way and what was typed behind it, in order. `undefined`: nobody knows yet how it ends. */
  private waiting: { entry: Entry | null | undefined }[] = [];

  /** The end of what was typed, as runs of text and keys. */
  readonly view = this.segments.asReadonly();
  /** Something was typed a moment ago: the echo is on show. */
  readonly lingering = this.fresh.asReadonly();

  constructor(system: () => PcSystem | undefined) {
    this.typed = new TypedEcho(system);
  }

  /** Notes what has just gone to the PC and starts the linger time over. */
  record(entry: Entry): void {
    if (this.waiting.length > 0) this.waiting.push({ entry });
    else this.show(entry);
  }

  /**
   * Holds the place of a text on its way to the PC: what is typed meanwhile waits behind it. The answer ends the wait, with the
   * entry to show or `null` for a text that was not sent.
   */
  hold(): (entry: Entry | null) => void {
    const held: { entry: Entry | null | undefined } = { entry: undefined };
    this.waiting.push(held);
    return (entry) => {
      held.entry = entry;
      while (this.waiting.length > 0 && this.waiting[0].entry !== undefined) {
        const next = this.waiting.shift()!.entry;
        if (next) this.show(next);
      }
    };
  }

  private show(entry: Entry): void {
    entry(this.typed);
    this.segments.set(this.typed.view());
    this.fresh.set(true);
    this.stop();
    this.timer = setTimeout(() => this.fresh.set(false), ECHO_LINGER_MS);
  }

  clear(): void {
    this.stop();
    this.waiting = [];
    this.fresh.set(false);
    this.typed.clear();
    this.segments.set(this.typed.view());
  }

  /** Drops the pending linger timer. */
  stop(): void {
    clearTimeout(this.timer);
  }
}
