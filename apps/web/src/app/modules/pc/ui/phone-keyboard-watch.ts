import { signal } from '@angular/core';
import { belowVisibleArea } from '../input/viewport-fit';

/** The window this close to its full height again has no phone keyboard over it (px). */
const KEYBOARD_GONE_MARGIN_PX = 80;
/** A phone that never says the keyboard left gets the row of keys after this long. */
export const KEYS_AFTER_KEYBOARD_MS = 600;

export interface PhoneKeyboardHost {
  /** The keyboard mode is on. */
  typing(): boolean;
  /** The echo floats over the area, so what the keyboard covers of it matters. */
  floating(): boolean;
  field(): HTMLElement;
  /** The system closed the keyboard by itself. */
  closedBySystem(): void;
}

/** Follows the phone keyboard by the size of the window: when it leaves and how much of the area it covers. */
export class PhoneKeyboardWatch {
  private readonly hidden = signal(0);
  /** How much of the area around the field is behind the phone keyboard now (px). */
  readonly covered = this.hidden.asReadonly();

  /** The width of the window at the last measure (it changed: the phone turned). */
  private lastWidth = 0;
  /** The tallest height seen without the keyboard: the base to tell that it opened and closed. */
  private height = 0;
  /** The window already shrank with the keyboard open: the next return to full size is the system closing it. */
  private shrunk = false;
  private stopWait: (() => void) | null = null;
  private stopListening: (() => void) | null = null;

  constructor(
    private readonly doc: Document,
    private readonly host: PhoneKeyboardHost,
  ) {}

  get fullHeight(): number {
    return this.height;
  }

  start(): void {
    const win = this.doc.defaultView;
    const viewport = win?.visualViewport ?? null;
    this.height = viewport?.height ?? 0;
    const onViewport = () => this.watchViewport(viewport!.height);
    const onCovered = () => this.measureCovered();
    viewport?.addEventListener('resize', onViewport);
    viewport?.addEventListener('resize', onCovered);
    viewport?.addEventListener('scroll', onCovered);
    this.lastWidth = win?.innerWidth ?? 0;
    // Turning the phone changes the full height: the base is measured again (the window resizes with no keyboard).
    let rotation: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      if ((win?.innerWidth ?? 0) !== this.lastWidth) this.recalibrate();
    };
    const onRotate = () => {
      clearTimeout(rotation);
      rotation = setTimeout(() => this.recalibrate(), 350);
    };
    win?.addEventListener('resize', onResize);
    win?.addEventListener('orientationchange', onRotate);
    this.stopListening = () => {
      viewport?.removeEventListener('resize', onViewport);
      viewport?.removeEventListener('resize', onCovered);
      viewport?.removeEventListener('scroll', onCovered);
      win?.removeEventListener('resize', onResize);
      win?.removeEventListener('orientationchange', onRotate);
      clearTimeout(rotation);
    };
  }

  stop(): void {
    this.stopListening?.();
    this.stopListening = null;
    this.cancelWait();
  }

  /** The keyboard mode has just turned on. */
  opened(): void {
    this.shrunk = false;
  }

  /** Calls `gone` once the window is back near `full`, or after a while on a phone that never says so. */
  whenGone(full: number, gone: () => void): void {
    this.cancelWait();
    const viewport = this.doc.defaultView?.visualViewport;
    const isGone = () => !viewport || viewport.height >= full - KEYBOARD_GONE_MARGIN_PX;
    if (isGone()) {
      gone();
      return;
    }
    const done = () => {
      this.cancelWait();
      gone();
    };
    const onResize = () => {
      if (isGone()) done();
    };
    const timer = setTimeout(done, KEYS_AFTER_KEYBOARD_MS);
    viewport!.addEventListener('resize', onResize);
    this.stopWait = () => {
      clearTimeout(timer);
      viewport!.removeEventListener('resize', onResize);
    };
  }

  cancelWait(): void {
    this.stopWait?.();
    this.stopWait = null;
  }

  measureCovered(): void {
    const win = this.doc.defaultView;
    if (!win || !this.host.typing() || !this.host.floating()) return;
    const area = this.host.field().offsetParent?.getBoundingClientRect();
    const visibleBottom = win.innerHeight - belowVisibleArea(win);
    this.hidden.set(area ? Math.max(0, Math.ceil(area.bottom - visibleBottom)) : 0);
  }

  /** The window shrank (the system keyboard opened) and went back to full size (the system closed it). */
  private watchViewport(height: number): void {
    if (!this.host.typing()) {
      this.height = height;
      return;
    }
    if (height < this.height - 120) {
      this.shrunk = true;
    } else if (
      (this.shrunk && height >= this.height - KEYBOARD_GONE_MARGIN_PX) ||
      // The base was left low (the phone turned with the keyboard open) and the window grew: the keyboard closed.
      height > this.height + 120
    ) {
      this.shrunk = false;
      this.height = height;
      this.host.closedBySystem();
    }
  }

  /** The phone turned (or the window changed width): the previous full height no longer holds. */
  private recalibrate(): void {
    const win = this.doc.defaultView;
    if (!win) return;
    this.lastWidth = win.innerWidth;
    this.shrunk = false;
    const viewport = win.visualViewport;
    // Without the keyboard the base is the height now; with it open, the larger of the two the browser reports.
    this.height = this.host.typing()
      ? Math.max(viewport?.height ?? 0, win.innerHeight)
      : (viewport?.height ?? win.innerHeight);
  }
}
