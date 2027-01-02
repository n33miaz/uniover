import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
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

export const worked = (phase: AccessPhase | null) =>
  phase === 'put:ok' || phase === 'begin:already_allowed';

const NO_NAMES: AccessNames = { pc: '', tv: '' };
const NONE_FOUND: readonly AddFoundTv[] = [];

/** What the sheet of one TV shows to one account, and how far its delivery went. */
class Delivery {
  readonly phase = signal<AccessPhase>('choose');
  readonly names = signal(NO_NAMES);
  readonly found = signal(NONE_FOUND);
  readonly stuck = signal(false);
  readonly codeUntil = signal<number | null>(null);
  pc: AddPc | null = null;
  left = false;
  /** Nobody asked for it yet: it moves no PC, and gives its turn to whoever asks. */
  alone = false;
  reply: ((value: AddFoundTv | true | null) => void) | null = null;
  /** The TV a PC was taken from, until the delivery works or the PC is back on it. */
  former: string | null = null;

  constructor(
    readonly account: string | null,
    readonly tv: TvSummary,
  ) {}

  /** The answer of the person to what the phase asks; only the first one counts. */
  answer(value: AddFoundTv | true | null): void {
    const { reply } = this;
    this.reply = null;
    reply?.(value);
  }

  ask(): Promise<AddFoundTv | true | null> {
    return new Promise((reply) => (this.reply = reply));
  }
}

/**
 * Gives to one PC the permission that a Samsung TV gave to this phone (ADR 0062), one delivery at a time. It outlives the
 * sheet: what was already sent, or a PC taken from its TV, is followed to the end. What is shown is only of the account and the
 * TV of the open sheet. The offer and the sealed text are only in the variables of the delivery that uses them.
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
  private readonly telemetry = inject(ClientTelemetry);

  /** Another account, or nobody, starts with nothing on the screen. */
  private readonly shown = linkedSignal<string | null, Delivery | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  readonly phase = computed<AccessPhase>(() => this.shown()?.phase() ?? 'choose');
  /** The PC of the delivery, and the TV it leaves. */
  readonly names = computed(() => this.shown()?.names() ?? NO_NAMES);
  /** The TVs the PC found, when the person has to say which is this one. */
  readonly found = computed(() => this.shown()?.found() ?? NONE_FOUND);
  /** The PC did not go back to the TV it had. */
  readonly stuck = computed(() => this.shown()?.stuck() ?? false);
  /** When the code stops being worth. */
  readonly codeUntil = computed(() => this.shown()?.codeUntil() ?? null);
  /** The PC has the permission. */
  readonly done = computed(() => worked(this.phase()));

  private readonly started = signal<Delivery | null>(null);
  /** A delivery that started by itself shows its code on this PC, and only the person is missing. */
  readonly asksCode = computed(() => {
    const one = this.started();
    const pc = one?.pc;
    return pc && one.account === this.session.accountId() && one.phase() === 'code'
      ? { tv: one.tv, pc }
      : null;
  });

  /** The delivery of the last sheet, which may be of an account that already left. */
  private last: Delivery | null = null;
  /** The ones that run or wait for their turn. */
  private readonly running = new Set<Delivery>();
  /** Ends with the last delivery that asked for a turn. */
  private turn: Promise<void> = Promise.resolve();

  /** The sheet opened. Its delivery under way goes on; with one PC there is nothing to choose. */
  open(tv: TvSummary, pcs: readonly AddPc[]): void {
    const account = this.session.accountId();
    const under = [...this.running].find((one) => one.account === account && one.tv.id === tv.id);
    // One that waits for an answer would hold the turn of the next.
    if (this.last !== under) this.leave();
    this.release(under);
    const delivery = under ?? new Delivery(account, tv);
    delivery.left = false;
    delivery.alone = false;
    this.last = delivery;
    this.shown.set(delivery);
    if (under) return;
    // A name from the start, so the height of the sheet is already the one of the next steps.
    delivery.names.set({ pc: pcs[0]?.name ?? '', tv: '' });
    if (pcs.length === 1) this.give(pcs[0]);
  }

  /** Starts with no sheet and no tap, up to the code. `undefined`: another one is under way, and this one did not start. */
  async startAlone(tv: TvSummary, pc: AddPc): Promise<End | undefined> {
    if (this.running.size > 0) return undefined;
    const delivery = new Delivery(this.session.accountId(), tv);
    delivery.alone = true;
    delivery.pc = pc;
    delivery.names.set({ pc: pc.name, tv: '' });
    delivery.phase.set('finding');
    this.started.set(delivery);
    return this.follow(delivery, 'choose', () => this.deliver(delivery, pc));
  }

  /** Gives up the ones that started by themselves, but for `except`. */
  release(except?: Delivery): void {
    for (const one of this.running) {
      if (!one.alone || one === except) continue;
      one.left = true;
      one.answer(null);
    }
  }

  /** "Tentar de Novo". */
  retry(): void {
    const pc = this.shown()?.pc;
    if (pc) this.give(pc);
  }

  /** Starts a delivery by a tap, unless the one of this sheet is under way. */
  give(pc: AddPc): void {
    const delivery = this.shown();
    if (!delivery || this.running.has(delivery)) return;
    this.release();
    delivery.pc = pc;
    delivery.stuck.set(false);
    if (!delivery.former) delivery.names.set({ pc: pc.name, tv: '' });
    const before = delivery.phase();
    delivery.phase.set('finding');
    void this.follow(delivery, before, () => this.deliver(delivery, pc));
  }

  /** The answer of the person to what the phase asks; only the first one counts. */
  answer(value: AddFoundTv | true | null): void {
    this.shown()?.answer(value);
  }

  /** The sheet closed: nothing else starts, and a PC that waited for another try goes back to its TV. */
  leave(): void {
    const delivery = this.last;
    if (!delivery) return;
    delivery.left = true;
    delivery.answer(null);
    if (!this.running.has(delivery) && delivery.former) {
      void this.follow(delivery, delivery.phase(), async () => null);
    }
  }

  /** `before`: the phase to go back to when the person gives up. */
  private async follow(
    delivery: Delivery,
    before: AccessPhase,
    run: () => Promise<End>,
  ): Promise<End> {
    this.running.add(delivery);
    const turn = this.turn;
    let pass!: () => void;
    this.turn = new Promise((done) => (pass = done));
    try {
      await turn;
      const end = await run();
      if (worked(end)) delivery.former = null;
      // The PC may have the permission, and only the next begin tells: it stays where the answer will be true.
      else if (end !== 'put:unknown' || delivery.left) await this.putBack(delivery);
      delivery.phase.set(end ?? (before.includes(':') ? before : 'put:expired'));
      if (delivery.account !== this.session.accountId()) return end;
      if (end && !worked(end)) {
        const code = `tv_access:${end}`;
        this.telemetry.record({ kind: 'command-failure', module: 'tv', code });
      }
      if (worked(end)) {
        this.offer.settle(delivery.tv.id);
        void this.store.refreshTvs();
      }
      if (delivery.left) this.tell(delivery, end);
      return end;
    } finally {
      this.running.delete(delivery);
      pass();
    }
  }

  /** The sheet is gone: how what was already sent ended is told on the remote. */
  private tell(delivery: Delivery, end: End): void {
    const names = delivery.names();
    const said = end?.startsWith('put:') ? [accessViews(names)[end].text] : [];
    if (delivery.stuck()) said.push(accessStuckText(names));
    if (said.length > 0) this.store.tell(worked(end) ? 'info' : 'error', said.join(' '));
  }

  /** The person is still here, in the same account. */
  private current({ left, account }: Delivery): boolean {
    return !left && account === this.session.accountId();
  }

  private async deliver(delivery: Delivery, pc: AddPc): Promise<End> {
    // It may have waited for the one before.
    if (!this.current(delivery)) return null;
    const end = await this.once(delivery, pc);
    const elsewhere = end === 'begin:tv_not_selected' || end === 'put:tv_not_selected';
    if (!elsewhere || delivery.former || delivery.alone) return end;
    return (
      (await this.move(delivery, pc)) ?? (this.current(delivery) ? this.once(delivery, pc) : null)
    );
  }

  /** One begin, one sealed text and one put. */
  private async once(delivery: Delivery, pc: AddPc): Promise<End> {
    const { tv } = delivery;
    delivery.phase.set('finding');
    const offer = await this.routes.begin(tv.id, pc.slug);
    if (typeof offer === 'string') return `begin:${offer}`;
    if (!this.current(delivery)) return null;
    const given = await this.seal(delivery, offer);
    if (given === null || typeof given === 'string') return given;
    if (!this.current(delivery)) return null;
    delivery.phase.set('sending');
    return `put:${await this.routes.put(tv.id, offer.transferId, given.sealed)}`;
  }

  /**
   * The window of the app opens by a tap, with the app surely on the screen. Closed before the end, it may open again for the
   * same delivery: the PC still shows the code.
   */
  private async seal(delivery: Delivery, offer: AccessOffer): Promise<{ sealed: string } | End> {
    const until = Date.now() + DELIVERY_MS;
    delivery.codeUntil.set(until);
    for (let phase: AccessPhase = 'code'; ;) {
      delivery.phase.set(phase);
      const late = setTimeout(() => delivery.answer(null), until - Date.now());
      const typing = await delivery.ask();
      clearTimeout(late);
      if (!typing) return this.current(delivery) ? 'put:expired' : null;
      delivery.phase.set('window');
      try {
        const id = this.phones.find(delivery.tv.id)?.nativeId;
        if (!id) return 'app:unknown_tv';
        const { sealed } = await this.phones.plugin()!.givePermission!({ id, ...offer });
        return typeof sealed === 'string' ? { sealed } : 'app:failed';
      } catch (error) {
        const code = phoneErrorCode(error);
        const end = ACCESS_APP_ENDS.find((known) => known === code) ?? 'failed';
        if (end !== 'cancelled' && end !== 'hidden') return `app:${end}`;
        if (!this.current(delivery)) return null;
        phase = `app:${end}`;
      }
    }
  }

  /** The PC drives another TV: it passes to this one only after the person says so. `null`: it did, or the person left. */
  private async move(delivery: Delivery, pc: AddPc): Promise<End> {
    delivery.phase.set('looking');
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
    if (!this.current(delivery)) return null;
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
    delivery.names.set({ pc: pc.name, tv: name.replace(/^TV\s+/i, '') });
    // Without the id of its TV there is no way back to it.
    if (own && !driven) return 'move:held';

    let to = others[0];
    if (others.length > 1) {
      delivery.found.set(others);
      delivery.phase.set('which');
      const chosen = await delivery.ask();
      if (!chosen || chosen === true) return null;
      to = chosen;
    }
    delivery.phase.set('move');
    if (!(await delivery.ask())) return null;

    delivery.phase.set('moving');
    delivery.former = driven?.id ?? null;
    const ended = await this.switchTo(pc, to.id);
    if (ended === 'done') return null;
    // The PC said that it did not change: there is nothing to undo.
    if (['offline', 'unsupported', 'not_found'].includes(ended)) delivery.former = null;
    return 'move:not_moved';
  }

  private async putBack(delivery: Delivery): Promise<void> {
    const { former, pc } = delivery;
    delivery.former = null;
    if (!former || !pc || delivery.account !== this.session.accountId()) return;
    delivery.phase.set('back');
    delivery.stuck.set((await this.switchTo(pc, former)) !== 'done');
  }

  /** Followed to the end even without the sheet: the PC has to be on one TV or on the other. */
  private switchTo(pc: AddPc, id: string) {
    return switchPcTv(this.api, pc.slug, id, SWITCH, () => true).catch(() => 'switch' as const);
  }
}
