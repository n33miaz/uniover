import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, linkedSignal, untracked } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { PhoneTvs } from './transport/phone-tvs';
import { TvAccess } from './tv-access';
import { type AddPc, TvAddApi } from './tv-add-api';
import { TvSelection } from './tv-selection';

/** Where the TVs whose line the person used or sent away are, per account. */
export function pcOfferStorageKey(accountId: string): string {
  return `uniover.tv.pc-offer.${encodeURIComponent(accountId)}`;
}

/**
 * Who may give the permission of the phone to a PC, and to which PCs: only in an app that seals it, and only the owner of a
 * Samsung TV without a PC that accepted this phone. No route tells what a PC can do, so one that is on is offered, and the
 * delivery says when it needs an update.
 */
@Injectable({ providedIn: 'root' })
export class TvPcOffer {
  private readonly session = inject(SessionState);
  private readonly access = inject(TvAccess);
  private readonly phones = inject(PhoneTvs);
  private readonly selection = inject(TvSelection);
  private readonly api = inject(TvAddApi);
  private readonly storage = inject(DOCUMENT).defaultView;

  /** The TV in use, when its permission can be given. */
  readonly tv = computed(() => {
    const tv = this.selection.selected();
    const mine = tv?.kind === 'samsung' && tv.appOnly === true && tv.isOwner === true;
    // With a PC of its own on another TV, what it needs is that PC back.
    if (!mine || tv.away || !this.access.view() || !this.phones.givesPermission()) return null;
    return this.phones.find(tv.id)?.status.needsPairing === false ? tv : null;
  });
  private readonly about = computed(() => {
    const tv = this.tv();
    return tv && `${this.session.accountId()} ${tv.id}`;
  });
  private readonly _pcs = linkedSignal<string | null, readonly AddPc[]>({
    source: this.about,
    computation: () => [],
  });
  /** The PCs of the person, or shared with them, that are on. */
  readonly pcs = this._pcs.asReadonly();
  /** There is a TV to give and a PC to take. */
  readonly ready = computed(() => this.tv() !== null && this.pcs().length > 0);

  private readonly settled = linkedSignal<string | null, readonly string[]>({
    source: () => this.session.accountId(),
    computation: (accountId) => this.read(accountId),
  });
  /** The line on the remote: until the person uses it or sends it away, for this TV. */
  readonly line = computed(() => this.ready() && !this.settled().includes(this.tv()!.id));

  constructor() {
    effect(() => {
      if (this.about()) untracked(() => void this.refresh());
    });
  }

  /** Reads which PCs are on. A failed read keeps what was known. */
  async refresh(): Promise<void> {
    const about = this.about();
    if (!about) return;
    const pcs = await this.api.reachablePcs().catch(() => null);
    if (pcs && about === this.about()) this._pcs.set(pcs.filter((pc) => pc.online));
  }

  /** The line does not come back for this TV. */
  settle(tvId: string): void {
    const accountId = this.session.accountId();
    if (!accountId || this.settled().includes(tvId)) return;
    this.settled.update((all) => [...all, tvId]);
    try {
      const all = JSON.stringify(this.settled());
      this.storage?.localStorage.setItem(pcOfferStorageKey(accountId), all);
    } catch {
      // no storage: it lasts until the page reloads
    }
  }

  private read(accountId: string | null): readonly string[] {
    if (!accountId) return [];
    try {
      const raw = this.storage?.localStorage.getItem(pcOfferStorageKey(accountId));
      const all: unknown = JSON.parse(raw ?? '[]');
      return Array.isArray(all) ? all.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }
}
