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

/** On this device, for whoever uses it: there is nothing personal in it. */
export const PC_KEYS_OPEN_KEY = 'uniover.pc.keys-open.v1';

function read(): PcKeysOpenValue {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PC_KEYS_OPEN_KEY) ?? 'null');
    const stored = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const flag = (place: PcKeysPlace) => {
      const found = stored[place];
      return typeof found === 'boolean' ? found : PC_KEYS_OPEN_DEFAULTS[place];
    };
    return { mouse: flag('mouse'), screen: flag('screen') };
  } catch {
    return PC_KEYS_OPEN_DEFAULTS;
  }
}

/** Whether the row of keys was left open or closed, remembered on the device. */
@Injectable({ providedIn: 'root' })
export class PcKeysOpen {
  private readonly value = signal(read());

  isOpen(place: PcKeysPlace): boolean {
    return this.value()[place];
  }

  set(place: PcKeysPlace, open: boolean): void {
    this.value.update((value) => ({ ...value, [place]: open }));
    try {
      localStorage.setItem(PC_KEYS_OPEN_KEY, JSON.stringify(this.value()));
    } catch {
      // No storage: the choice lasts until the app closes.
    }
  }
}
