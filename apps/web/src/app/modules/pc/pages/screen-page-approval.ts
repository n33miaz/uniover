import { computed, signal, type Signal } from '@angular/core';
import type { DirectOfferRefusal } from '../../../core/direct/direct-channel';
import type { PcFailure } from '../data/pc-failure';

/** What the approval reads from the page and how it asks the PC again; each is read at the time of use. */
export interface ScreenApprovalSources {
  /** The module failure on show (`PcStore.notice`). */
  readonly storeNotice: Signal<PcFailure | null>;
  /** Why the direct channel offer was refused (`DirectChannel.pcOfferRefusal`). */
  readonly offerRefusal: Signal<DirectOfferRefusal | null>;
  readonly accountId: Signal<string | null>;
  readonly requestApproval: () => Promise<unknown>;
}

/** The approval of this device on the PC: what blocks the direct channel and the button that asks for it again. */
export class ScreenPageApproval {
  private readonly requesting = signal(false);
  readonly retrying = this.requesting.asReadonly();

  readonly directBlock = computed<DirectOfferRefusal | null>(() => {
    const storeKind = this.sources.storeNotice()?.kind;
    const offerKind = this.sources.offerRefusal();
    if (offerKind === 'forbidden') return offerKind;
    if (
      storeKind === 'device-denied' ||
      storeKind === 'device-pending' ||
      storeKind === 'device-unknown'
    ) {
      return storeKind;
    }
    return offerKind;
  });

  /** A casca (`PcPage`) já mostra o botão "Tentar de Novo" quando `store.notice()` está pendente; aqui evita duplicar. */
  readonly showRetry = computed(() => {
    const block = this.directBlock();
    if (block !== 'device-pending' && block !== 'device-unknown') return false;
    const kind = this.sources.storeNotice()?.kind;
    return kind !== 'device-pending' && kind !== 'device-unknown';
  });

  constructor(private readonly sources: ScreenApprovalSources) {}

  async retry(): Promise<void> {
    if (this.requesting()) return;
    const account = this.sources.accountId();
    this.requesting.set(true);
    try {
      await this.sources.requestApproval();
    } finally {
      if (this.sources.accountId() === account) this.requesting.set(false);
    }
  }

  /** The account changed: the button is free again, and a request of the previous account no longer touches it. */
  reset(): void {
    this.requesting.set(false);
  }
}
