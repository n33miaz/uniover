import { Injectable, InjectionToken, signal } from '@angular/core';

/**
 * How the bottom keys are put away and brought back. `corner`: a round arrow in the corner opens into the row of keys
 * itself, on the mouse and on the screen. `bar`: an arrow above the row slides it in and out, only on the screen.
 * Another design is a new value here with its own stylesheet beside `pc-bottom-keys-corner.css`.
 */
export type PcKeysDesign = 'corner' | 'bar';

export const PC_KEYS_DESIGN = new InjectionToken<PcKeysDesign>('PC_KEYS_DESIGN', {
  providedIn: 'root',
  factory: () => 'corner',
});

/** The keys are kept open or closed on each place apart: the image wants the room, the mouse wants the keys. */
export type PcKeysPlace = 'mouse' | 'screen';

type PcKeysOpenValue = Readonly<Record<PcKeysPlace, boolean>>;

export const PC_KEYS_OPEN_DEFAULTS: PcKeysOpenValue = { mouse: true, screen: false };

/** On this device, for whoever uses it: there is nothing personal in it. Only the screen is kept (`{ screen }`). */
export const PC_KEYS_OPEN_KEY = 'uniover.pc.keys-open.v1';

/** The mouse starts open every time: a "closed" stored by an older version is ignored. */
function read(): PcKeysOpenValue {
  try {
    const stored = JSON.parse(localStorage.getItem(PC_KEYS_OPEN_KEY) ?? 'null') as {
      screen?: unknown;
    } | null;
    const screen = stored?.screen;
    return typeof screen === 'boolean'
      ? { ...PC_KEYS_OPEN_DEFAULTS, screen }
      : PC_KEYS_OPEN_DEFAULTS;
  } catch {
    return PC_KEYS_OPEN_DEFAULTS;
  }
}

/** Whether the row of keys is open or closed: on the screen as it was left on the device, on the mouse until the app closes. */
@Injectable({ providedIn: 'root' })
export class PcKeysOpen {
  private readonly value = signal(read());

  isOpen(place: PcKeysPlace): boolean {
    return this.value()[place];
  }

  set(place: PcKeysPlace, open: boolean): void {
    this.value.update((value) => ({ ...value, [place]: open }));
    if (place === 'mouse') return;
    try {
      localStorage.setItem(PC_KEYS_OPEN_KEY, JSON.stringify({ screen: open }));
    } catch {
      // No storage: the choice lasts until the app closes.
    }
  }
}
