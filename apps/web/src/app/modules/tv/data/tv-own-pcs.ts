import { Injectable, Injector, computed, inject, linkedSignal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { TvAccess } from './tv-access';
import { AddPc, TvAddApi } from './tv-add-api';

/** Where "Conectar nova TV" leads: the step by step, connecting a PC first (`/conectar`), or no entry at all. */
export type TvAddEntry = 'flow' | 'connect' | null;

/**
 * The PCs an account that is not the administrator paired itself, each with the TV it drives. They decide where
 * "Conectar nova TV" leads and who may pair the TV again. The list belongs to the account that asked for it: it is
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

  /** The administrator always gets the step by step; the others only leave it when their list is known to be empty. */
  readonly entry = computed<TvAddEntry>(() => {
    const role = this.session.role();
    if (role === 'owner') return 'flow';
    if (role !== 'guest' || !this.access.view()) return null;
    return this.list()?.length === 0 ? 'connect' : 'flow';
  });

  /** One of the account's own PCs drives this TV. */
  drives(tvId: string | undefined): boolean {
    return tvId !== undefined && (this.list() ?? []).some((pc) => pc.tvId === tvId);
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
