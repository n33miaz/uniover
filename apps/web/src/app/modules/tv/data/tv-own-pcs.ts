import { Injectable, Injector, computed, inject, linkedSignal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { TvAccess } from './tv-access';
import { AddPc, TvAddApi } from './tv-add-api';

/** Where "Conectar nova TV" leads: the step by step, or no entry at all. */
export type TvAddEntry = 'flow' | null;

/**
 * The PCs an account that is not the administrator paired itself, each with the TV it drives. They decide who may
 * pair the TV again. The list belongs to the account that asked for it: it is
 * forgotten when the account changes, and a late answer for another account is dropped.
 */
@Injectable({ providedIn: 'root' })
export class TvOwnPcs {
  private readonly session = inject(SessionState);
  private readonly access = inject(TvAccess);
  private readonly injector = inject(Injector);
  private readonly list = linkedSignal<string | null, readonly AddPc[] | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  /** Only the last read counts. */
  private run = 0;

  /** Whoever may see the TV gets the step by step, which says what works on the device: no PC is needed to open it. */
  readonly entry = computed<TvAddEntry>(() => {
    const role = this.session.role();
    if (role === 'owner') return 'flow';
    return role === 'guest' && this.access.view() ? 'flow' : null;
  });

  /** One of the account's own PCs drives this TV. */
  drives(tvId: string | undefined): boolean {
    return tvId !== undefined && (this.list() ?? []).some((pc) => !pc.shared && pc.tvId === tvId);
  }

  /** The TV of a PC is chosen by the administrator, or by the account that paired that PC. */
  async mayChoose(tvId: string): Promise<boolean> {
    if (this.entry() === null) return false;
    if (this.session.role() === 'owner') return true;
    await this.load();
    return this.drives(tvId);
  }

  /** Reads the list again. The administrator does not need it. A failed read keeps what was known. */
  async load(): Promise<void> {
    if (this.session.role() !== 'guest' || !this.access.view()) return;
    const run = ++this.run;
    const account = this.session.accountId();
    try {
      const pcs = await this.injector.get(TvAddApi).pcs();
      if (run === this.run && account === this.session.accountId()) this.list.set(pcs);
    } catch {
      // no answer: the next read settles it
    }
  }
}
