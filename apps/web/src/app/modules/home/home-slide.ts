/** `--dur-slow`, `--dur-base` and `--ease-out` of the stylesheet. */
const SLIDE_MS = { slow: 360, base: 200 } as const;
const EASE = 'cubic-bezier(0.22, 0.8, 0.24, 1)';

const running = new WeakMap<HTMLElement, Animation>();

/** Where the element is drawn now, in the middle of a slide too. */
export const drawnAt = (element: HTMLElement): number => element.getBoundingClientRect().left;

/** Stops the slide of the element, which goes to its place at once. */
export function stopSlide(element: HTMLElement): void {
  running.get(element)?.cancel();
  running.delete(element);
}

/** The element goes through these frames at the pace of a slide, and stops the one it was in. */
export function slideThrough(
  element: HTMLElement,
  frames: Keyframe[],
  pace: keyof typeof SLIDE_MS,
): void {
  stopSlide(element);
  if (!element.animate) return;
  running.set(element, element.animate(frames, { duration: SLIDE_MS[pace], easing: EASE }));
}

/** The element leaves `from` (where it was drawn) for its place. A new slide starts from wherever the last one was. */
export function slideFrom(element: HTMLElement, from: number, pace: keyof typeof SLIDE_MS): void {
  stopSlide(element);
  const offset = from - drawnAt(element);
  if (Math.abs(offset) < 1) return;
  slideThrough(element, [{ translate: `${offset}px 0` }, { translate: '0 0' }], pace);
}

/** The element goes from one `translate` to another; `null` when this browser cannot animate. */
export const glide = (element: HTMLElement, from: string, to: string): Animation | null =>
  element.animate?.([{ translate: from }, { translate: to }], {
    duration: SLIDE_MS.base,
    easing: EASE,
  }) ?? null;

/**
 * A row of a list leaves `from` (its old `offsetTop`) for its place. Only what is inside it moves: the row itself stays in
 * its place, where the pointer that drags looks for it.
 */
export function slideRow(row: HTMLElement, from: number | undefined): void {
  const offset = (from ?? row.offsetTop) - row.offsetTop;
  if (!offset) return;
  for (const part of Array.from(row.children)) {
    part.animate?.([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], {
      duration: SLIDE_MS.base,
      easing: EASE,
    });
  }
}
