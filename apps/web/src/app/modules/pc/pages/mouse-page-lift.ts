import type { WritableSignal } from '@angular/core';
import { belowVisibleArea } from '../input/viewport-fit';

/** What the Mouse page lends to keep its action bar above the phone keyboard. */
export interface MousePageLiftParts {
  readonly win: Window | null;
  /** The page element: the echo of the typed text is looked up inside it. */
  readonly host: HTMLElement;
  readonly pad: () => HTMLElement;
  readonly bar: HTMLElement;
  /** How far (px) the echo and the action bar rise; 0 when they fit. */
  readonly lift: WritableSignal<number>;
}

/**
 * Follows the visible part of the window while the action bar is there: its bottom never goes behind the keyboard.
 * Returns what stops following and puts the lift back to 0.
 */
export function keepAboveKeyboard({ win, host, pad, bar, lift }: MousePageLiftParts): () => void {
  if (!win) return () => undefined;
  let frame = 0;
  const measure = () => {
    frame = 0;
    const now = lift();
    const over =
      bar.getBoundingClientRect().bottom + now - (win.innerHeight - belowVisibleArea(win));
    // Too short for both rows (a small phone lying sideways): the text keeps its place in sight, the keys give way.
    const echo = host.querySelector('.echo')?.getBoundingClientRect().top;
    const room = (echo ?? 0) + now - (win.visualViewport?.offsetTop ?? 0);
    lift.set(Math.max(0, Math.ceil(Math.min(over, room))));
  };
  const schedule = () => {
    if (frame === 0) frame = win.requestAnimationFrame(measure);
  };
  // The page above gives this one a new height after the keyboard moves: the size of the pad tells when.
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  sizes?.observe(pad());
  sizes?.observe(bar);
  const viewport = win.visualViewport;
  win.addEventListener('resize', schedule);
  win.addEventListener('scroll', schedule, { passive: true });
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  schedule();
  return () => {
    sizes?.disconnect();
    win.removeEventListener('resize', schedule);
    win.removeEventListener('scroll', schedule);
    viewport?.removeEventListener('resize', schedule);
    viewport?.removeEventListener('scroll', schedule);
    if (frame !== 0) win.cancelAnimationFrame(frame);
    lift.set(0);
  };
}
