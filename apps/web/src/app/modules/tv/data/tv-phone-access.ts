import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { phoneErrorCode } from './transport/phone-errors';
import { PhoneTvs } from './transport/phone-tvs';
import { type AddFoundTv, type AddPc, TvAddApi } from './tv-add-api';
import { type SwitchLimits, switchPcTv } from './tv-add-flow-switch';
import {
  ADD_SWITCH_MS,
  ADD_SWITCH_POLL_MS,
  ADD_SWITCH_SCAN_MAX_MS,
  ADD_SWITCH_SCAN_MS,
  ADD_WAIT_MS,
  ownName,
} from './tv-add-steps';
import { tvShortName } from './tv-name';
import { type AccessOffer, TvPhoneAccessApi, refusalOf } from './tv-phone-access-api';
import {
  ACCESS_APP_ENDS,
  type AccessEnd,
  type AccessNames,
  type AccessPhase,
  accessStuckText,
  accessViews,
} from './tv-phone-access-texts';
import { TvPcOffer } from './tv-pc-offer';
import { TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';
import type { TvSummary } from './tv-types';

/** How long the PC keeps a delivery, and its code on the screen. */
export const DELIVERY_MS = 5 * 60_000;

const SWITCH: SwitchLimits = {
  waitMs: ADD_WAIT_MS,
  switchMs: ADD_SWITCH_MS,
  switchPollMs: ADD_SWITCH_POLL_MS,
  switchScanMs: ADD_SWITCH_SCAN_MS,
  switchScanMaxMs: ADD_SWITCH_SCAN_MAX_MS,
};

/** `null`: the person left before the end, which needs no words. */
type End = AccessEnd | null;

const worked = (phase: AccessPhase | null) =>
  phase === 'put:ok' || phase === 'begin:already_allowed';

/**
 * Gives to one PC the permission that a Samsung TV gave to this phone (ADR 0062), one delivery at a time. It outlives the
 * sheet: what was already sent, or a PC taken from its TV, is followed to the end. The offer and the sealed text are only
 * in the variables of the delivery that uses them.
 */
@Injectable({ providedIn: 'root' })
export class TvPhoneAccess {
  private readonly routes = inject(TvPhoneAccessApi);
  private readonly api = inject(TvAddApi);
  private readonly phones = inject(PhoneTvs);
  private readonly store = inject(TvStore);
  private readonly session = inject(SessionState);
  private readonly offer = inject(TvPcOffer);
  private readonly prefs = inject(TvPrefs);

  private readonly _phase = signal<AccessPhase>('choose');
  readonly phase = this._phase.asReadonly();
  /** The PC of the delivery, and the TV it leaves. */
  readonly names = signal<AccessNames>({ pc: '', tv: '' });
  /** The TVs the PC found, when the person has to say which is this one. */
  readonly found = signal<readonly AddFoundTv[]>([]);
  /** The PC did not go back to the TV it had. */
  readonly stuck = signal(false);
  /** When the code stops being worth. */
  readonly codeUntil = signal<number | null>(null);
  /** The PC has the permission. */
  readonly done = computed(() => worked(this.phase()));

  private tv: TvSummary | null = null;
  private pc: AddPc | null = null;
  private account: string | null = null;
  private running = false;
  private left = false;
  private reply: ((value: AddFoundTv | true | null) => void) | null = null;
  /** The TV a PC was taken from, until the delivery works or the PC is back on it. */
  private former: string | null = null;

  /** The sheet opened. A delivery under way goes on; with one PC there is nothing to choose. */
  open(tv: TvSummary, pcs: readonly AddPc[]): void {
    this.left = false;
    if (this.running) return;
    this.tv = tv;
    this._phase.set('choose');
    // A name from the start, so the height of the sheet is already the one of the next steps.
    this.names.set({ pc: pcs[0]?.name ?? '', tv: '' });
    if (pcs.length === 1) this.give(pcs[0]);
  }

  /** "Tentar de Novo". */
  retry(): void {
    if (this.pc) this.give(this.pc);
  }

  /** Starts a delivery by a tap, unless one is under way. */
  give(pc: AddPc): void {
    const tv = this.tv;
    if (this.running || !tv) return;
    this.pc = pc;
    this.account = this.session.accountId();
    this.stuck.set(false);
    if (!this.former) this.names.set({ pc: pc.name, tv: '' });
    void this.follow(() => this.deliver(tv, pc));
  }

  /** The answer of the person to what the phase asks; only the first one counts. */
  answer(value: AddFoundTv | true | null): void {
    const reply = this.reply;
    this.reply = null;
    reply?.(value);
  }

  /** The sheet closed: nothing else starts, and a PC that waited for another try goes back to its TV. */
  leave(): void {
    this.left = true;
    this.answer(null);
    if (!this.running && this.former) void this.follow(async () => null);
  }

  private async follow(run: () => Promise<End>): Promise<void> {
    const before = this._phase();
    this.running = true;
    try {
      const end = await run();
      if (worked(end)) this.former = null;
      // The PC may have the permission, and only the next begin tells: it stays where the answer will be true.
      else if (end !== 'put:unknown' || this.left) await this.putBack();
      this._phase.set(end ?? (before.includes(':') ? before : 'put:expired'));
      if (this.account !== this.session.accountId()) return;
      if (worked(end)) {
        if (this.tv) this.offer.settle(this.tv.id);
        void this.store.refreshTvs();
      }
      if (this.left) this.tell(end);
    } finally {
      this.running = false;
    }
  }

  /** The sheet is gone: how what was already sent ended is told on the remote. */
  private tell(end: End): void {
    const names = this.names();
    const said = end?.startsWith('put:') ? [accessViews(names)[end].text] : [];
    if (this.stuck()) said.push(accessStuckText(names));
    if (said.length > 0) this.store.tell(worked(end) ? 'info' : 'error', said.join(' '));
  }

  /** The person is still here, in the same account. */
  private current(): boolean {
    return !this.left && this.account === this.session.accountId();
  }

  private async deliver(tv: TvSummary, pc: AddPc): Promise<End> {
    const end = await this.once(tv, pc);
    const elsewhere = end === 'begin:tv_not_selected' || end === 'put:tv_not_selected';
    if (!elsewhere || this.former) return end;
    return (await this.move(pc)) ?? (this.current() ? this.once(tv, pc) : null);
  }

  /** One begin, one sealed text and one put. */
  private async once(tv: TvSummary, pc: AddPc): Promise<End> {
    this._phase.set('finding');
    const offer = await this.routes.begin(tv.id, pc.slug);
    if (typeof offer === 'string') return `begin:${offer}`;
    if (!this.current()) return null;
    const given = await this.seal(tv, offer);
    if (given === null || typeof given === 'string') return given;
    if (!this.current()) return null;
    this._phase.set('sending');
    return `put:${await this.routes.put(tv.id, offer.transferId, given.sealed)}`;
  }

  /**
   * The window of the app opens by a tap, with the app surely on the screen. Closed before the end, it may open again for the
   * same delivery: the PC still shows the code.
   */
  private async seal(tv: TvSummary, offer: AccessOffer): Promise<{ sealed: string } | End> {
    const until = Date.now() + DELIVERY_MS;
    this.codeUntil.set(until);
    for (let phase: AccessPhase = 'code'; ;) {
      this._phase.set(phase);
      const late = setTimeout(() => this.answer(null), until - Date.now());
      const typing = await this.ask();
      clearTimeout(late);
      if (!typing) return this.current() ? 'put:expired' : null;
      this._phase.set('window');
      try {
        const id = this.phones.find(tv.id)?.nativeId;
        if (!id) return 'app:unknown_tv';
        const { sealed } = await this.phones.plugin()!.givePermission!({ id, ...offer });
        return typeof sealed === 'string' ? { sealed } : 'app:failed';
      } catch (error) {
        const code = phoneErrorCode(error);
        const end = ACCESS_APP_ENDS.find((known) => known === code) ?? 'failed';
        if (end !== 'cancelled' && end !== 'hidden') return `app:${end}`;
        if (!this.current()) return null;
        phase = `app:${end}`;
      }
    }
  }

  private ask(): Promise<AddFoundTv | true | null> {
    return new Promise((reply) => (this.reply = reply));
  }

  /** The PC drives another TV: it passes to this one only after the person says so. `null`: it did, or the person left. */
  private async move(pc: AddPc): Promise<End> {
    this._phase.set('looking');
    let items: readonly AddFoundTv[];
    try {
      const seen = await this.api.scan(pc.slug);
      if (seen.status !== 'ok') return `begin:${seen.status}`;
      items = seen.items;
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 409) return 'move:in_use';
      const refusal = refusalOf(error);
      return refusal === 'refused' ? 'begin:failed' : `begin:${refusal ?? 'no_answer'}`;
    }
    if (!this.current()) return null;
    const others = items.filter((item) => item.kind === 'samsung' && !item.controlled);
    if (others.length === 0) return 'move:absent';

    const driven = items.find((item) => item.controlled);
    const tvs = this.store.tvs() ?? [];
    const own = tvs.find((item) => item.agentSlug === pc.slug || item.id === pc.tvId);
    const name = own
      ? this.prefs.nameOf(own) || tvShortName(own, tvs)
      : driven
        ? ownName(driven)
        : '';
    // "a TV Sala", and not "a TV TV Sala".
    this.names.set({ pc: pc.name, tv: name.replace(/^TV\s+/i, '') });
    // Without the id of its TV there is no way back to it.
    if (own && !driven) return 'move:held';

    let to = others[0];
    if (others.length > 1) {
      this.found.set(others);
      this._phase.set('which');
      const chosen = await this.ask();
      if (!chosen || chosen === true) return null;
      to = chosen;
    }
    this._phase.set('move');
    if (!(await this.ask())) return null;

    this._phase.set('moving');
    this.former = driven?.id ?? null;
    const ended = await this.switchTo(pc, to.id);
    if (ended === 'done') return null;
    // The PC said that it did not change: there is nothing to undo.
    if (['offline', 'unsupported', 'not_found'].includes(ended)) this.former = null;
    return 'move:not_moved';
  }

  private async putBack(): Promise<void> {
    const former = this.former;
    this.former = null;
    if (!former || !this.pc || this.account !== this.session.accountId()) return;
    this._phase.set('back');
    this.stuck.set((await this.switchTo(this.pc, former)) !== 'done');
  }

  /** Followed to the end even without the sheet: the PC has to be on one TV or on the other. */
  private switchTo(pc: AddPc, id: string) {
    return switchPcTv(this.api, pc.slug, id, SWITCH, () => true).catch(() => 'switch' as const);
  }
}
