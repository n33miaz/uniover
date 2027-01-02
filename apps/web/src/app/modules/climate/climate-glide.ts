/** How fast the value goes after its end: for one touch, while touches keep coming, and under a finger. */
const ONE = 26;
const SERIES = 10;
const HELD = 45;
/** A new end this soon after the last one is part of a series: a held key, or quick touches. */
const SERIES_MS = 300;
/** The part of the way that is left when it is there: nobody sees it, and every way takes the same time. */
const NEAR = 0.0015;
const FRAME_MS = 16;

/**
 * One value that follows its end with the movement of a damped spring: a new end only bends the movement that is already
 * going, so a held key is one long glide. It never passes the end, and no frame is asked for once it is there.
 */
export class Glide {
  private value = 0;
  private end = 0;
  private near = 0;
  private speed = 0;
  private placed = false;
  private series = false;
  private held = false;
  private asked = -Infinity;
  private last: number | null = null;
  private frame: number | null = null;

  constructor(
    private readonly view: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>,
    /** Draws the value; `moving` is false in the last frame. */
    private readonly draw: (value: number, moving: boolean) => void,
  ) {}

  /** The first end, and every one while `still`, is taken at once. */
  to(end: number, { still = false, held = false } = {}): void {
    if (still || !this.placed) {
      this.stop();
      this.placed = true;
      this.end = end;
      this.arrive();
      return;
    }
    this.held = held;
    if (end === this.end) return;
    const now = Date.now();
    this.series = now - this.asked < SERIES_MS;
    this.asked = now;
    this.end = end;
    this.near = NEAR * Math.abs(end - this.value);
    this.draw(this.value, true);
    this.frame ??= this.view.requestAnimationFrame(this.step);
  }

  stop(): void {
    if (this.frame !== null) this.view.cancelAnimationFrame(this.frame);
    this.frame = null;
    this.last = null;
  }

  private readonly step = (time: number): void => {
    const seconds = Math.max(1, this.last === null ? FRAME_MS : time - this.last) / 1000;
    this.last = time;
    const waits = this.series && Date.now() - this.asked < SERIES_MS;
    const pull = this.held ? HELD : waits ? SERIES : ONE;
    const away = this.value - this.end;
    // The exact solution of the spring for this frame: a slow frame moves further, and never breaks it.
    const fade = Math.exp(-pull * seconds);
    const push = (this.speed + pull * away) * seconds;
    const next = (away + push) * fade;
    this.speed = (this.speed - pull * push) * fade;
    if (Math.abs(next) < this.near || next * away < 0) {
      this.frame = null;
      this.last = null;
      this.arrive();
      return;
    }
    this.value = this.end + next;
    this.draw(this.value, true);
    this.frame = this.view.requestAnimationFrame(this.step);
  };

  private arrive(): void {
    this.value = this.end;
    this.speed = 0;
    this.draw(this.value, false);
  }
}
