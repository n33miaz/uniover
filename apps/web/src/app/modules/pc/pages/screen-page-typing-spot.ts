import {
  type Injector,
  type Signal,
  afterNextRender,
  computed,
  effect,
  untracked,
} from '@angular/core';
import { MIN_ZOOM } from '../data/screen-image-view';
import type { ScreenInput } from '../input/screen-input';
import { belowVisibleArea } from '../input/viewport-fit';

/** How far (px) from the edges of the image area in sight the place where the person types stays: a line of text. */
const TYPING_SPOT_MARGIN_PX = 24;

export interface ScreenTypingSpotParts {
  doc: Document;
  /** Carries the lift of the image to the stylesheet. */
  host: HTMLElement;
  injector: Injector;
  /** The phone keyboard is open. */
  typing: Signal<boolean>;
  hasFrame: Signal<boolean>;
  image: () => HTMLElement | undefined;
  frame: () => HTMLElement | undefined;
  shell: () => HTMLElement | undefined;
  /** Where the PC cursor is on the image, in percent of its height. */
  spot: Signal<{ top: number } | null>;
  screenInput: Pick<ScreenInput, 'scale' | 'touching' | 'syncStage' | 'resetZoom'>;
}

/** Keeps the place where the person types in sight while the phone keyboard is open. Needs an injection context. */
export function watchScreenTypingSpot(parts: ScreenTypingSpotParts): void {
  const zoomed = computed(() => parts.screenInput.scale() > MIN_ZOOM);
  let typingSpot: { zoomEnded(): void } | null = null;

  /**
   * The phone types: the image rises, with its zoom, as much as it takes for the place of the PC cursor (where the person
   * clicked to type) to stay above the phone keyboard and the line with the typed text. The result undoes it.
   */
  const keepInSight = (): (() => void) => {
    const win = parts.doc.defaultView;
    const image = parts.image();
    const frame = parts.frame();
    const shell = parts.shell();
    const spot = parts.spot();
    if (!win || !image || !frame || !shell || !spot) return () => undefined;
    const { style } = parts.host;
    let lift = 0;
    let over = false;
    /** Where the spot is with the image in its place. */
    const place = () => {
      const { top, height } = image.getBoundingClientRect();
      return top + (height * spot.top) / 100 + lift;
    };
    const area = frame.getBoundingClientRect();
    // Out of sight already: the person moved the image to look at something else.
    if (place() < area.top || place() > area.bottom) return () => undefined;
    const raise = (px: number) => {
      if (px === lift) return;
      lift = px;
      if (px > 0) style.setProperty('--pc-image-lift', `${px}px`);
      else style.removeProperty('--pc-image-lift');
      // The next touch uses the image where it is now.
      parts.screenInput.syncStage();
    };
    const measure = () => {
      if (over) return;
      const { top, bottom } = frame.getBoundingClientRect();
      // The room of the typed text comes from the stylesheet, which knows where that line stands.
      const text = Number.parseFloat(win.getComputedStyle(shell).scrollPaddingBottom) || 0;
      const start = Math.max(top, win.visualViewport?.offsetTop ?? 0) + TYPING_SPOT_MARGIN_PX;
      const end =
        Math.min(bottom, win.innerHeight - belowVisibleArea(win)) - text - TYPING_SPOT_MARGIN_PX;
      raise(Math.max(0, Math.round(place() - Math.max(start, end))));
    };
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    sizes?.observe(frame);
    typingSpot = {
      // The height was for the enlarged image: the small one rests in its place and is measured there, once drawn.
      zoomEnded: () => {
        raise(0);
        if (!parts.screenInput.touching) parts.screenInput.resetZoom();
        afterNextRender(measure, { injector: parts.injector });
      },
    };
    const viewport = win.visualViewport;
    win.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    return () => {
      over = true;
      typingSpot = null;
      sizes?.disconnect();
      win.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      raise(0);
    };
  };

  effect((onCleanup) => {
    if (parts.typing() && parts.hasFrame()) onCleanup(untracked(keepInSight));
  });
  effect(() => {
    if (!zoomed()) untracked(() => typingSpot?.zoomEnded());
  });
}
