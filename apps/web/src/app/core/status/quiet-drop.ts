/**
 * How long a drop stays silent: the server is replaced several times a day and comes back within this time, so the screens
 * keep what they knew and only say something after it. The one place that sets it.
 */
export const QUIET_DROP_MS = 20_000;

/** The waits between two tries while the server does not answer: they grow, and the last one repeats. */
export const RETRY_PAUSES_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000];

/** Tries again by itself with growing pauses until someone says it worked (`stop`). */
export class GrowingRetry {
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly run: () => void) {}

  /** Plans the next try; with one already planned, nothing changes. */
  plan(): void {
    if (this.timer !== undefined) return;
    const pause = RETRY_PAUSES_MS[Math.min(this.attempt++, RETRY_PAUSES_MS.length - 1)];
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.run();
    }, pause);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.attempt = 0;
  }
}

/** Follows the drops of the server as one screen sees them, to tell a passing one from an answer that stands. */
export class DropWatch {
  private first: number | null = null;
  private last: number | null = null;
  private answered = false;

  /** Something got no answer, or a stream was cut. */
  trouble(): void {
    this.last = Date.now();
    this.first ??= this.last;
    this.answered = false;
  }

  /** The server is back after a drop: the PCs still have to reach it, so the time to wait for them starts now. */
  back(): void {
    if (this.first === null || this.answered) return;
    this.answered = true;
    this.last = Date.now();
  }

  /** The state is known again. */
  settled(): void {
    this.first = null;
  }

  /** The drop is recent: nothing is said about it yet. */
  get silent(): boolean {
    return this.first !== null && Date.now() - this.first < QUIET_DROP_MS;
  }

  /** The server may have just started: what it does not know yet is not news. */
  get returning(): boolean {
    return this.last !== null && Date.now() - this.last < QUIET_DROP_MS;
  }
}
