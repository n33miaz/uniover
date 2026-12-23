import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import {
  UniOverVolumeEvent,
  UniOverVolumePlugin,
  readUniOverVolume,
} from '../../core/native/native-plugins';

export type VolumeDirection = UniOverVolumeEvent['key'];

/** Shortest time between two events of a held button. */
export const HARDWARE_VOLUME_REPEAT_MS = 250;

/** Where the device remembers that the person turned the volume buttons off. */
export const HARDWARE_VOLUME_KEY = 'uniover.tv.volume-keys';

/**
 * The phone's volume buttons, inside the Android app, between `start()` and `stop()` and only while the page is visible;
 * the rest of the time they change the phone's own volume. A browser and an older app have no bridge: nothing happens.
 */
export class HardwareVolume {
  private readonly plugin: UniOverVolumePlugin | null;
  private wanted = false;
  /** The subscription to the app's events; it exists only while the buttons are the page's. */
  private subscription: { remove(): unknown } | null = null;
  private readonly sync = () => {
    if (this.wanted && this.doc.visibilityState !== 'hidden') this.take();
    else this.release();
  };

  constructor(
    private readonly doc: Document,
    private readonly onKey: (key: VolumeDirection, repeat: boolean) => void,
    private readonly repeatMs = HARDWARE_VOLUME_REPEAT_MS,
  ) {
    this.plugin = doc.defaultView ? readUniOverVolume(doc.defaultView) : null;
  }

  /** The app hands over the volume buttons (checked by the bridge method, not by the app version). */
  get supported(): boolean {
    return this.plugin !== null;
  }

  start(): void {
    if (this.wanted || !this.plugin) return;
    this.wanted = true;
    this.doc.addEventListener('visibilitychange', this.sync);
    this.sync();
  }

  stop(): void {
    this.wanted = false;
    this.doc.removeEventListener('visibilitychange', this.sync);
    this.sync();
  }

  private take(): void {
    if (!this.plugin || this.subscription) return;
    this.subscription = this.plugin.addListener('volumeKey', ({ key, repeat }) => {
      if (key === 'up' || key === 'down') this.onKey(key, repeat);
    });
    this.ask({ enabled: true, repeatMs: this.repeatMs });
  }

  private release(): void {
    if (!this.subscription) return;
    this.ask({ enabled: false });
    this.subscription.remove();
    this.subscription = null;
  }

  private ask(options: { enabled: boolean; repeatMs?: number }): void {
    // Refused: the buttons keep changing the phone's own volume.
    this.plugin?.setEnabled(options).catch(() => undefined);
  }
}

/** Whether the volume buttons may control the TV: on by default, remembered on this device for every account and TV. */
@Injectable({ providedIn: 'root' })
export class HardwareVolumeChoice {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly value = signal(this.read());
  readonly enabled = this.value.asReadonly();

  set(enabled: boolean): void {
    this.value.set(enabled);
    try {
      this.win?.localStorage.setItem(HARDWARE_VOLUME_KEY, enabled ? 'on' : 'off');
    } catch {
      // Storage full or blocked: the choice is valid for this visit.
    }
  }

  private read(): boolean {
    try {
      return this.win?.localStorage.getItem(HARDWARE_VOLUME_KEY) !== 'off';
    } catch {
      return true;
    }
  }
}
