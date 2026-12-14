import { type DestroyRef, type Signal, signal } from '@angular/core';

/** A phone lying sideways (not a tablet, whose landscape still has room for the header and the switch). */
export const PC_LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 540px)';

/** Follows the phone's rotation: `true` while it lies sideways. Without `matchMedia` (tests, old browsers) it stays false. */
export function landscapeWatch(
  doc: Document,
  destroy: DestroyRef,
  query = PC_LANDSCAPE_QUERY,
): Signal<boolean> {
  const media = doc.defaultView?.matchMedia?.(query);
  const value = signal(media?.matches ?? false);
  if (!media) return value;
  const change = (event: MediaQueryListEvent) => value.set(event.matches);
  media.addEventListener('change', change);
  destroy.onDestroy(() => media.removeEventListener('change', change));
  return value.asReadonly();
}
