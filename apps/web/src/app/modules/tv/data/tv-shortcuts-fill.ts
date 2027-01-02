import { RETRY_PAUSES_MS } from '../../../core/status/quiet-drop';

/**
 * The waits between two tries. They start as the ones of `GrowingRetry` and go on growing: a TV may really have no apps to tell,
 * and a screen left open must not ask the server every few seconds for it.
 */
export const FILL_PAUSES_MS: readonly number[] = [...RETRY_PAUSES_MS, 15_000, 30_000, 60_000];

/** Looks for the apps of the TV again, one try at a time, for as long as they are `wanted`. */
export class TvShortcutsFill {
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The try that is on its way: no other is planned before it ends or takes too long. */
  private current: object | null = null;

  constructor(
    private readonly host: {
      /** There is no app on the screen, and a try now could bring them. */
      readonly wanted: () => boolean;
      readonly run: () => void;
      /** How long a try may hold back the next one. */
      readonly timeoutMs: () => number;
    },
  ) {}

  /** A try left. When it ends, or takes too long to, the next one is planned if the apps are still wanted. */
  follow(done: Promise<unknown>): void {
    const mine = {};
    this.current = mine;
    clearTimeout(this.timer);
    this.timer = undefined;
    const end = () => {
      clearTimeout(overdue);
      if (this.current !== mine) return;
      this.current = null;
      this.plan();
    };
    const overdue = setTimeout(end, this.host.timeoutMs());
    done.then(end, end);
  }

  /** With a try on its way or already planned, nothing changes. */
  plan(): void {
    if (this.current || this.timer !== undefined || !this.host.wanted()) return;
    const pause = FILL_PAUSES_MS[Math.min(this.attempt++, FILL_PAUSES_MS.length - 1)];
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.host.wanted()) return;
      this.host.run();
      this.plan();
    }, pause);
  }

  /** Something that kept the apps from coming changed: the pauses start again. */
  restart(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.attempt = 0;
    this.plan();
  }

  stop(): void {
    this.current = null;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.attempt = 0;
  }
}
