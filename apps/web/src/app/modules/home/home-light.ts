import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';

/** How long the light around the card rests after one lap, whatever the person does meanwhile. */
export const HOME_LIGHT_REST_MS = 5 * 60_000;

/** When the last lap began. In the storage of the device, so a page that loads again keeps the rest. */
const LAST_LAP_KEY = 'uniover.home.light.v1';

/** The pace of the light around the card of the home: rare, so that it never tires. */
@Injectable({ providedIn: 'root' })
export class HomeLight {
  private readonly motion = inject(PrefersReducedMotion);
  private readonly win = inject(DOCUMENT).defaultView;
  private last = this.read();

  /** Asks for a lap now. A lap that is given starts the rest. */
  take(): boolean {
    if (this.motion.reduced()) return false;
    const now = Date.now();
    // A time still to come is of a clock that went back.
    if (now >= this.last && now - this.last < HOME_LIGHT_REST_MS) return false;
    this.last = now;
    try {
      this.win?.localStorage.setItem(LAST_LAP_KEY, String(now));
    } catch {
      // Blocked storage: the rest lasts while the page does.
    }
    return true;
  }

  private read(): number {
    try {
      const kept = Number(this.win?.localStorage.getItem(LAST_LAP_KEY) ?? NaN);
      return Number.isFinite(kept) ? kept : -Infinity;
    } catch {
      return -Infinity;
    }
  }
}
