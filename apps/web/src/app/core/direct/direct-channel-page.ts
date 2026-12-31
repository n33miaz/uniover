/** What the channel does as the page comes and goes. */
export interface DirectPageHost {
  /** A short trip away keeps the channel open: it only counts as left after {@link graceMs}. */
  readonly staysAWhile: () => boolean;
  /** How long the page may stay hidden before it counts as left, asked as it hides. */
  readonly graceMs: () => number;
  /**
   * A frozen page runs no timer, so the grace may be long over on return: hidden for longer than this, it counts as left then.
   * `null` when the time away does not matter.
   */
  readonly frozenLimitMs: () => number | null;
  /** The page is hidden for good, or going away. */
  readonly left: () => void;
  /** The page is on show again; `withinGrace` when it never counted as left. */
  readonly returned: (withinGrace: boolean) => void;
}

/** Follows the page while a screen wants the direct channel: hidden, back, and when it came back. */
export class DirectPageWatch {
  private hidden = false;
  private hiddenAt = 0;
  private resumedAt: number | null = null;
  /** Runs while the page is hidden and the channel still open. */
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanup: (() => void) | null = null;

  constructor(private readonly host: DirectPageHost) {}

  /** Hidden, but still within the grace. */
  get awayForAMoment(): boolean {
    return this.graceTimer !== null;
  }

  start(): void {
    this.hidden = document.visibilityState === 'hidden';
    const onPageHide = () => {
      this.clearGrace();
      this.hidden = true;
      this.resumedAt = null;
      this.host.left();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (this.host.staysAWhile()) {
          this.clearGrace();
          this.graceTimer = setTimeout(onPageHide, this.host.graceMs());
          this.hiddenAt = Date.now();
        } else {
          onPageHide();
        }
      } else {
        if (this.awayForAMoment && this.overslept()) onPageHide();
        const withinGrace = this.awayForAMoment;
        this.clearGrace();
        if (this.hidden) {
          this.hidden = false;
          this.resumedAt = performance.now();
        }
        this.host.returned(withinGrace);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    this.cleanup = () => {
      this.clearGrace();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }

  stop(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.resumedAt = null;
  }

  /** When the page came back after the channel had closed, told once; `null` when it did not. */
  takeResumedAt(): number | null {
    const at = this.resumedAt;
    this.resumedAt = null;
    return at;
  }

  private overslept(): boolean {
    const limit = this.host.frozenLimitMs();
    return limit !== null && Date.now() - this.hiddenAt > limit;
  }

  private clearGrace(): void {
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }
}
