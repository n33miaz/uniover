import { Injectable, signal } from '@angular/core';
import type { PcKeysPlace } from './pc-bottom-keys-state';

type PcArrowsOpenValue = Readonly<Record<PcKeysPlace, boolean>>;

/** On this device, for whoever uses it: there is nothing personal in it. */
export const PC_ARROWS_OPEN_KEY = 'uniover.pc.arrows-open.v1';

function read(): PcArrowsOpenValue {
  try {
    const stored = JSON.parse(localStorage.getItem(PC_ARROWS_OPEN_KEY) ?? 'null') as Partial<
      Record<PcKeysPlace, unknown>
    > | null;
    return { mouse: stored?.mouse === true, screen: stored?.screen === true };
  } catch {
    return { mouse: false, screen: false };
  }
}

/** Whether the pad of arrows is open, on each tab apart: closed until it is asked for, then as it was left on the device. */
@Injectable({ providedIn: 'root' })
export class PcArrowsOpen {
  private readonly value = signal(read());

  isOpen(place: PcKeysPlace): boolean {
    return this.value()[place];
  }

  set(place: PcKeysPlace, open: boolean): void {
    this.value.update((value) => ({ ...value, [place]: open }));
    try {
      localStorage.setItem(PC_ARROWS_OPEN_KEY, JSON.stringify(this.value()));
    } catch {
      // No storage: the choice lasts until the app closes.
    }
  }
}
