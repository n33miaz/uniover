import { DOCUMENT } from '@angular/common';
import { computed, effect, inject, untracked } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { nothingSent, wakeNeverStarted } from './transport/phone-errors';
import { PhoneTvAccount } from './transport/phone-tv-account';
import {
  type PhoneTurnOn,
  type PhoneTvLinks,
  PhoneTvs,
  isDeviceTv,
  isPhoneTv,
  nativeIdOf,
  sameContent,
} from './transport/phone-tvs';
import { phoneState } from './tv-api';
import { TvSelection } from './tv-selection';
import type { TvState, TvSummary } from './tv-types';

/** The first wait before trying again to put a TV of this phone in the account; each one after it doubles, up to the last. */
export const ENTRY_RETRY_MS = 5_000;
export const ENTRY_RETRY_MAX_MS = 300_000;

/** How a request to the phone ended. */
export interface PhoneOpened {
  /** The agent must not be called. */
  readonly handled: boolean;
  /** Only after a request to turn the TV on that the phone carried. */
  readonly turnOn: PhoneTurnOn | null;
}

/**
 * What `TvStore` needs to know about the TVs the app controls from the phone itself, with no PC: whether the phone carries
 * the TV in use, what that changes in the state shown, and the TVs only this phone knows in the list of the account.
 * `currentAccount` tells if what the store holds still belongs to the account of the session.
 *
 * Created by the store, in its injection context.
 */
export class TvStorePhone {
  /** Empty in a browser. */
  private readonly phones = inject(PhoneTvs);
  private readonly selection = inject(TvSelection);
  private readonly session = inject(SessionState);
  private readonly doc = inject(DOCUMENT);

  /** Puts the TVs only of this phone in the account. */
  private readonly account = inject(PhoneTvAccount);

  /** `showing`: the remote is in front of the person. */
  constructor(
    private readonly currentAccount: () => boolean,
    private readonly showing: () => boolean,
  ) {}

  /** The TV in use, if this phone paired it. */
  readonly tv = computed(() =>
    this.currentAccount() ? this.phones.find(this.selection.tvId()) : null,
  );
  /** The phone reaches the TV now: the commands go through it and the state is what the TV tells it. */
  readonly carries = computed(() => this.tv()?.status.reachable === true);
  /** Only a phone reaches the TV: there is no PC behind it, and the server takes no command for it. */
  readonly only = computed(() => isPhoneTv(this.selection.tvId()));
  /** The phone, and not a PC, controls the TV in use (`PhoneTvs.controls`). */
  readonly controls = computed(() => this.phones.controls(this.selection.tvId()));
  /** The phone controls the TV in use by a pairing of its own, which the TV still accepts. */
  readonly paired = computed(() => this.controls() && this.tv()?.status.needsPairing === false);
  /** The TV itself tells the phone that it is off. */
  readonly saysOff = computed(() => this.carries() && this.tv()?.status.power === 'off');
  /** The phone is turning the TV in use on, and the TV has not said yet that it is. */
  readonly turningOn = computed(() => {
    const status = this.tv()?.status;
    const on = status?.reachable === true && status.power === 'on';
    return status !== undefined && !on && this.phones.turningOn(this.selection.tvId());
  });
  /** A TV this phone controls can be turned on by it. */
  readonly turnsOn = computed(() => this.tv()?.features.includes('wake') === true);
  /** The phone's system still has to let the app reach the devices of the network. */
  readonly needsPermission = computed(() => this.tv()?.status.needsPermission === true);

  /** The app could not read its TVs, and the one in use is among them: it is not gone, the next try asks again. */
  readonly unread = computed(() => this.only() && this.phones.unread());

  /** The app may control TVs: `open` has something to wait for. */
  get present(): boolean {
    return this.phones.present;
  }

  /** This account paired some TV on this phone. */
  get any(): boolean {
    return this.phones.any();
  }

  /** The state to show: the phone's when it carries the TV, otherwise the one the server gave. */
  state(server: TvState | null): TvState | null {
    return this.carries() ? phoneState(this.tv(), server) : server;
  }

  /**
   * The status of a TV the phone does not reach now; `null` when the server is the one to tell. When nobody else
   * reaches the TV (`alone`) the phone tells it for every TV it paired.
   */
  unreachedStatus(
    agentOnline: boolean,
    alone = false,
  ): 'not-paired' | 'tv-off' | 'unresponsive' | 'loading' | 'app-unpaired' | 'app-only' | null {
    const tv = this.tv();
    // With the PC on, it is the one in control: the phone's pairing is only missed without it.
    if (tv?.status.needsPairing && !agentOnline) return 'not-paired';
    if (alone ? !tv : !this.only()) return null;
    if (tv?.status.needsPermission) return 'unresponsive';
    if (tv) return tv.tried ? 'tv-off' : 'loading';
    if (this.unread()) return 'unresponsive';
    if (isDeviceTv(this.selection.tvId()) || !this.phones.asked()) return 'loading';
    // A TV of the account that another phone paired: this one may pair too, if it is an app that controls TVs of this kind.
    const kind = this.selection.selected()?.kind;
    if (kind === undefined && this.phones.available()) return 'loading';
    return this.phones.pairs(kind ?? null) ? 'app-unpaired' : 'app-only';
  }

  /** A TV only of this phone takes commands: a touch reopens the session, so one that did not answer keeps the buttons. */
  accepts(): boolean {
    const status = this.tv()?.status;
    return status !== undefined && !status.needsPairing && !status.needsPermission;
  }

  /**
   * Opens the session with the TV in use by the phone, or turns the TV on with `power`. The agent must not be called when the
   * phone reached the TV or may have acted on it, the request is no longer `live`, or the TV in use is still unknown.
   */
  async open(power: boolean, live: () => boolean): Promise<PhoneOpened> {
    await this.phones.start();
    if (!live()) return { handled: true, turnOn: null };
    const tvId = this.selection.tvId();
    // Without the TV in use there is no telling who carries it: the store asks again when the list arrives.
    if (tvId === null && this.phones.any()) return { handled: true, turnOn: null };
    if (!power) {
      const turning = this.phones.turningOn(tvId);
      const reached = turning || (await this.phones.open(tvId));
      return { handled: reached || this.phones.overdue(tvId), turnOn: null };
    }
    // The app drops what waited when the page is hidden: the person left, so no other way takes over.
    let hidden = false;
    const watch = () => (hidden ||= this.doc.visibilityState === 'hidden');
    this.doc.addEventListener('visibilitychange', watch);
    const turnOn = await this.phones
      .turnOn(tvId)
      .finally(() => this.doc.removeEventListener('visibilitychange', watch));
    // A second request to a TV that got the first one could turn it off again.
    const result = turnOn?.result ?? null;
    const unstarted =
      result !== null && wakeNeverStarted(result) && !hidden && !this.phones.waking(tvId);
    const acted = result !== null && !unstarted && !nothingSent(result);
    return { handled: acted || this.phones.reaches(tvId), turnOn };
  }

  /**
   * The list this device knows without the server: the last one the account had, ending with the TVs only this phone knows.
   * `null` when the account paired no TV here, and when the TV in use is not in it: only the server can tell about that one.
   * While the server may still answer (`alone` is false), a TV only of this phone is not chosen before the account's own.
   */
  async knownTvs(alone: boolean): Promise<TvSummary[] | null> {
    if (!this.phones.present) return null;
    await this.phones.start();
    if (!this.phones.any()) return null;
    const account = this.selection.lastList();
    const list = [...this.phones.dress(account), ...this.phones.deviceTvs()];
    const inUse = this.selection.tvId();
    const usable =
      inUse === null
        ? account.length > 0 || (alone && list.length > 0)
        : list.some((tv) => tv.id === inUse);
    return usable ? list : null;
  }

  /**
   * The list `fetch` brings for `account`, ending with the TVs only this phone knows. When it does not come, the first list is
   * the one this device knows (`knownTvs`), and after that it is `null`. `listFirst` tells if the store
   * still waits for the list to know which TV to open.
   */
  async listTvs(
    account: string | null,
    fetch: () => Promise<TvSummary[] | null>,
    listFirst: () => boolean,
  ): Promise<TvSummary[] | null> {
    if (this.phones.present) await this.phones.start();
    const before = this.phones.linked();
    try {
      const fetched = await fetch();
      if (!fetched) return null;
      const list = [...fetched, ...this.linkedSince(before, fetched)];
      if (account === this.session.accountId()) {
        this.account.followJoined(list);
        this.phones.reconcile(list, before);
        if (this.phones.present) this.selection.keepList(list);
      }
      // The phone could not read its TVs: the one in use is not gone, and no other takes its place.
      if (this.unread() && !listFirst()) return null;
      return [...this.phones.dress(list), ...this.phones.deviceTvs()];
    } catch {
      if (account === this.session.accountId()) this.account.miss();
      return this.selection.tvs() === null ? this.knownTvs(true) : null;
    }
  }

  /** The TVs that entered the account while the list was on its way, which it does not have yet. */
  private linkedSince(before: PhoneTvLinks, list: readonly TvSummary[]): TvSummary[] {
    const now = this.phones.linked();
    const added = Object.keys(now).flatMap((id) => (before[id] === now[id] ? [] : [now[id]]));
    return (this.selection.tvs() ?? []).filter(
      (tv) => added.includes(tv.id) && !list.some((item) => item.id === tv.id),
    );
  }

  /** The list of the server is on the screen: a TV only of this phone may enter the account now. */
  listed(): void {
    if (this.phones.any()) void this.account.register(this.showing);
  }

  /**
   * A TV of this phone that could not enter the account tries again by itself: `relist` reads the list, which ends in
   * `listed`. Without internet nothing is asked, and its return reads the list anyway.
   */
  keepEntering(relist: () => void): void {
    effect((onCleanup) => {
      const missed = this.account.missed();
      if (missed === 0) return;
      const wait = Math.min(ENTRY_RETRY_MS * 2 ** (missed - 1), ENTRY_RETRY_MAX_MS);
      const timer = setTimeout(relist, wait);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Both ids are of the same TV, reached only by this phone, that just entered the account: nothing else changes. */
  entered(from: string, to: string): boolean {
    return isDeviceTv(from) && isPhoneTv(to) && this.phones.linkedTo(nativeIdOf(from)) === to;
  }

  /** What this phone tells of its TVs enters the list at once, without waiting for the server. */
  keepListed(changed: () => void): void {
    effect(() => {
      const own = this.phones.deviceTvs();
      this.phones.reached();
      untracked(() => {
        const list = this.selection.tvs();
        if (!list) return;
        const next = [...this.phones.dress(list.filter((tv) => !isDeviceTv(tv.id))), ...own];
        if (!sameContent(next, list)) this.selection.setTvs(next);
        changed();
      });
    });
  }
}
