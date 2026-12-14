import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { AccountScope } from '../../../core/session/account-scope';
import { SCREEN_TIPS_CONFIG, screenTipsSeenKey } from './screen-tips';

/**
 * Whether the account has opened the gestures guide on this device, shared by every entry that opens it (the screen and the
 * mouse surface), so a visit from either one is remembered even when the screen layer is not there.
 */
@Injectable({ providedIn: 'root' })
export class PcScreenTipsSeen {
  private readonly doc = inject(DOCUMENT);
  private readonly account = inject(AccountScope).id;
  private readonly config = inject(SCREEN_TIPS_CONFIG);
  /** Bumped on every mark, here or in another tab, so `fresh` reads the stored mark again. */
  private readonly tick = signal(0);

  constructor() {
    // Another tab of this site wrote the mark (or cleared the storage, `key` null): read it again.
    const view = this.doc.defaultView;
    const changed = (event: StorageEvent) => {
      const account = this.account();
      if (event.key === null || (account !== null && event.key === screenTipsSeenKey(account)))
        this.tick.update((value) => value + 1);
    };
    view?.addEventListener('storage', changed);
    inject(DestroyRef).onDestroy(() => view?.removeEventListener('storage', changed));
  }

  /** The entries that open the guide carry a dot until the account opens it once on this device. */
  readonly fresh = computed(() => {
    this.tick();
    const account = this.account();
    if (!this.config.enabled || !this.config.markUntilOpened || account === null) return false;
    return this.read(screenTipsSeenKey(account)) === null;
  });

  markSeen(): void {
    const account = this.account();
    if (account !== null) {
      try {
        this.doc.defaultView?.localStorage.setItem(screenTipsSeenKey(account), String(Date.now()));
      } catch {
        // Sem armazenamento (modo privado cheio): o ponto volta na próxima visita, nada mais.
      }
    }
    this.tick.update((value) => value + 1);
  }

  private read(key: string): string | null {
    try {
      return this.doc.defaultView?.localStorage.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
}
