import { DOCUMENT } from '@angular/common';
import { DestroyRef, Signal, computed, effect, inject } from '@angular/core';
import {
  HardwareVolume,
  HardwareVolumeChoice,
  VolumeDirection,
} from '../../shared/input/hardware-volume';
import { TV_CONFIG } from './data/tv-config';
import { TvStore } from './data/tv-store';

/**
 * Inside the Android app the phone's volume buttons act on the TV while the remote is shown and the TV is connected.
 *
 * Created by the page, in its injection context; the buttons go back to the phone when the page is destroyed.
 */
export class TvPageVolumeKeys {
  private readonly store = inject(TvStore);
  private readonly config = inject(TV_CONFIG);
  private readonly choice = inject(HardwareVolumeChoice);
  private readonly volume = new HardwareVolume(
    inject(DOCUMENT),
    (key, repeat) => this.onVolumeKey(key, repeat),
    this.config.repeatIntervalMs,
  );
  private readonly takesVolumeKeys = computed(
    () =>
      this.choice.enabled() &&
      this.remoteShows() &&
      this.store.canSend() &&
      (this.store.status() === 'hot' || this.store.offWithinReach()),
  );
  /** The TV refused a key of the press in course: the button may still be held, but it stops repeating. */
  private volumePressFailed = false;

  constructor(private readonly remoteShows: Signal<boolean>) {
    inject(DestroyRef).onDestroy(() => this.volume.stop());
    effect(() => {
      if (this.takesVolumeKeys()) this.volume.start();
      else this.volume.stop();
    });
  }

  get supported(): boolean {
    return this.volume.supported;
  }

  /** The same rules as the volume keys on the screen: a repeat waits its turn, and a failure ends the repetition. */
  private onVolumeKey(key: VolumeDirection, repeat: boolean): void {
    if (!repeat) this.volumePressFailed = false;
    else if (this.volumePressFailed || this.store.inFlightKeys() >= this.config.maxKeysInFlight) {
      return;
    }
    void this.store.sendKey(key === 'up' ? 'VOLUME_UP' : 'VOLUME_DOWN').then((ok) => {
      if (!ok) this.volumePressFailed = true;
    });
  }
}
