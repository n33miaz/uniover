import { Injectable, computed, inject } from '@angular/core';
import { PcArmed } from '../data/pc-armed';
import { MAX_BATCHES_IN_FLIGHT, MAX_KEYS_IN_FLIGHT, PcInput } from '../data/pc-input';
import { PcStore } from '../data/pc-store';
import type { PcKey } from '../data/pc-types';

/**
 * Keys drawn on the page that go to the PC with no phone keyboard open, the same in both tabs: the armed keys count for one
 * press, and a held key repeats in batches on a PC with `pc.key.v2` and one by one on an older one.
 */
@Injectable({ providedIn: 'root' })
export class PcKeySender {
  private readonly input = inject(PcInput);
  private readonly armed = inject(PcArmed);
  private readonly store = inject(PcStore);

  readonly batched = this.store.supportsKeyV2;
  private readonly keysBusy = () => this.input.pending >= MAX_KEYS_IN_FLIGHT;
  /** Each batch carries several presses, so only one goes at a time. */
  private readonly batchesBusy = () => this.input.pending >= MAX_BATCHES_IN_FLIGHT;
  /** Too many keys without an answer: the repetition skips the round instead of piling up. */
  readonly busy = computed(() => (this.batched() ? this.batchesBusy : this.keysBusy));

  press(key: PcKey): void {
    const sent = this.input.press(key);
    // These change the text of the PC without the typing field knowing.
    if (sent && (key === 'ENTER' || key === 'TAB')) this.input.diverge();
  }

  /** `count` presses in one request, without the short vibration: the touch that started them had it. */
  repeat(key: PcKey, count: number): void {
    if (!this.store.canSend()) return;
    const modifiers = this.armed.take();
    this.input.sendKeyRepeat(key, count, modifiers);
    if (modifiers.length > 0) this.input.diverge();
  }
}
