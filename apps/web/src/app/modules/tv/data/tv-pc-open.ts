import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { PhoneTvs } from './transport/phone-tvs';
import { controllableTv } from './tv-hidden';
import { TvPcApi } from './tv-pc-api';
import { pcRecord } from './tv-same';
import { TvStore } from './tv-store';
import type { TvSummary } from './tv-types';

/** After a switch the program of the PC starts again: how long the page waits for it, and the pause between two looks. */
export const PC_BACK_MS = 45_000;
export const PC_BACK_POLL_MS = 3_000;

/** What the page says about the PC of the TV `tvId`. */
export type PcStep = { readonly tvId: string } & (
  | {
      readonly status: 'wait';
      /** The PC took the TV, which is this record now, and is coming back. */
      readonly to?: string;
      /** What the page said before stays while it waits. */
      readonly away: boolean;
    }
  | { readonly status: 'in_use'; readonly inUseTv: string }
  | { readonly status: 'not_found'; readonly pc: string }
  | { readonly status: 'failed' | 'elsewhere' | 'search' }
);

/**
 * Brings the PC to the TV in use when no phone reaches it. By itself it does that once for each time the PERSON opened the
 * page or chose the TV: two devices of one account, each on its TV, would otherwise take the PC from each other for ever.
 * A TV that loses its PC while it is on the screen only says so.
 */
@Injectable({ providedIn: 'root' })
export class TvPcOpen {
  private readonly api = inject(TvPcApi);
  private readonly store = inject(TvStore);
  private readonly phones = inject(PhoneTvs);
  private readonly session = inject(SessionState);

  private readonly _step = signal<PcStep | null>(null);
  readonly step = this._step.asReadonly();
  /** The PC took the TV on the screen and did not come back yet: no state of it is an error. */
  readonly returning = computed(() => {
    const step = this._step();
    const id = this.store.selectedTv()?.id;
    return step?.status === 'wait' && step.to !== undefined && (id === step.tvId || id === step.to);
  });
  /** The PC of the TV on the screen is on another one. */
  readonly away = computed(() => {
    const step = this._step();
    return step?.status === 'wait' ? step.away : this.store.selectedTv()?.away === true;
  });

  /** The page was just opened: whichever TV it shows first is the choice. */
  private opened = false;
  /** The TV the person chose and that was not opened yet. */
  private chosen: string | null = null;
  private account: string | null = null;
  /** Only the last request counts. */
  private turn = 0;

  /** The page is open while the caller lives (call it where `inject` works). */
  start(): void {
    this.begin();
    effect(() => {
      const account = this.session.accountId();
      const tv = this.store.selectedTv();
      const ready = this.phones.asked();
      untracked(() => {
        if (account !== null && account !== this.account) {
          if (this.account !== null) this.begin();
          this.account = account;
        }
        if (tv) this.look(tv, ready);
      });
    });
    inject(DestroyRef).onDestroy(() => this.put(null));
  }

  private begin(): void {
    this.put(null);
    this.opened = true;
    this.chosen = null;
  }

  /** The person chose a TV of the list. */
  choose(tvId: string): void {
    this.put(null);
    this.choiceIs(tvId);
    this.store.selectTv(tvId);
  }

  private look(tv: TvSummary, ready: boolean): void {
    if (this.opened) this.choiceIs(tv.id);
    const pc = pcRecord(tv, this.store.tvs() ?? []);
    if (pc && ready && !this.phones.find(tv.id)) {
      if (this.chosen === tv.id) this.choiceIs(pc.id);
      this.store.selectTv(pc.id);
    } else if (!tv.appOnly && this._step()?.status !== 'wait') {
      // It has its PC: losing it later is not a reason to bring it back.
      this.chosen = null;
      this.put(null);
    }
  }

  private choiceIs(tvId: string): void {
    this.opened = false;
    this.chosen = tvId;
  }

  /** The page shows a TV that has no PC and that no phone reaches. */
  arrive(tv: TvSummary): void {
    const step = this._step();
    if (!tv.appOnly || step?.tvId === tv.id || this.returning()) return;
    if (this.opened) this.choiceIs(tv.id);
    if (tv.isOwner && this.chosen === tv.id) void this.ask(tv, false);
    else this.put({ tvId: tv.id, status: tv.isOwner && tv.away ? 'elsewhere' : 'search' });
  }

  /** The person asks for the PC; `evenIfInUse`, knowing that somebody else uses the TV it has. */
  bring(evenIfInUse = false): void {
    const tv = this.store.selectedTv();
    if (tv) void this.ask(tv, evenIfInUse);
  }

  /** The PC stays with who is using it. */
  leave(): void {
    const tv = this.store.selectedTv();
    if (tv) this.put({ tvId: tv.id, status: 'elsewhere' });
  }

  private put(step: PcStep | null): number {
    this._step.set(step);
    return ++this.turn;
  }

  private async ask(tv: TvSummary, evenIfInUse: boolean): Promise<void> {
    this.chosen = null;
    const wait = { tvId: tv.id, status: 'wait', away: tv.away === true } as const;
    const turn = this.put(wait);
    const answer = await this.api.open(tv.id, evenIfInUse);
    if (turn === this.turn) {
      if (answer.status === 'ok') await this.comeBack({ ...wait, to: answer.tvId });
      else this.put({ tvId: tv.id, ...answer });
    } else if (answer.status === 'ok') {
      // The person went to another TV, which may be the one that lost the PC.
      await this.store.refreshTvs();
    }
  }

  private async comeBack(step: PcStep & { status: 'wait'; to: string }): Promise<void> {
    const turn = this.put(step);
    for (const until = Date.now() + PC_BACK_MS; ;) {
      const before = this.store.tvs();
      await this.store.refreshTvs();
      if (turn !== this.turn) return;
      const list = this.store.tvs();
      const tv = list?.find((item) => item.id === step.to);
      if (tv && this.store.selectedTv()?.id === step.tvId) this.store.selectTv(tv.id);
      // A list that was read and has the TV without a PC: another device already took it.
      if (Date.now() >= until || (list !== before && tv?.appOnly)) break;
      if (tv && isBack(tv)) {
        // The state of the page may be from when the PC was away.
        if (!this.store.canSend()) await this.store.refresh();
        break;
      }
      await new Promise((done) => setTimeout(done, PC_BACK_POLL_MS));
      if (turn !== this.turn) return;
    }
    if (turn === this.turn) this.put(null);
  }
}

/** The PC is connected and told how the TV is. It may say, right after starting, that the TV does not answer it yet. */
function isBack(tv: TvSummary): boolean {
  return tv.online && !!tv.link && tv.link !== 'unknown' && controllableTv(tv);
}
