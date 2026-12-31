import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, Injector, inject, linkedSignal } from '@angular/core';
import { SessionState } from '../../../../core/session/session-state';
import { LivrePhoneStore } from '../../livre/data/livre-phone';
import { type AddFromPhone, TvAddApi } from '../tv-add-api';
import { TvPrefs } from '../tv-prefs';
import { TvSelection } from '../tv-selection';
import type { TvSummary } from '../tv-types';
import {
  type PhoneTv,
  type PhoneTvLinks,
  PhoneTvs,
  isDeviceTv,
  phoneTvId,
  phoneTvsStorageKey,
  sameContent,
} from './phone-tvs';
import { TV_SAME_QUESTION } from './tv-link-question';

const ANSWERS_KEY = 'uniover.tv.phone-same';

/** What the person said of a TV the account may already have: another one, or nothing (the sheet was closed). */
type Answer = 'other' | 'later';

/**
 * Puts the TVs only of this phone in the account, in the background: the other phones see them, and they outlive this one.
 * It runs after each list the server gives, so it waits by itself for a phone without internet. Two pages of the same device
 * take turns, and each one follows what the other did.
 */
@Injectable({ providedIn: 'root' })
export class PhoneTvAccount {
  private readonly phones = inject(PhoneTvs);
  private readonly selection = inject(TvSelection);
  private readonly session = inject(SessionState);
  private readonly injector = inject(Injector);
  private readonly ask = inject(TV_SAME_QUESTION);
  private readonly win = inject(DOCUMENT).defaultView;

  private running: Promise<void> | null = null;
  private again = false;
  /** Some request of this round had no answer that settles it. */
  private late = false;
  /** By native id, how many screens still have something to ask about the TV. */
  private readonly held = new Map<string, number>();
  /** The refusals of this opening of the page, by account and TV: the next opening may try once more. */
  private readonly refused = new Set<string>();
  /** The joined records, by account, whose choices this page already took to the TV that stayed. */
  private readonly carried = new Set<string>();
  /** How many times in a row a TV of this phone could not enter the account in use, for no reason of its own. */
  private readonly _missed = linkedSignal<string | null, number>({
    source: () => this.session.accountId(),
    computation: () => 0,
  });
  readonly missed = this._missed.asReadonly();
  /** The person opened the list of TVs: the TVs with a closed question that may be asked again, until it closes. */
  private reopened: Set<string> | null = null;

  constructor() {
    const follow = (event: StorageEvent) => {
      const account = this.session.accountId();
      if (account && event.key === phoneTvsStorageKey(account)) this.follow();
    };
    this.win?.addEventListener('storage', follow);
    inject(DestroyRef).onDestroy(() => this.win?.removeEventListener('storage', follow));
  }

  /** `showing`: the person still has the remote in front, and may be asked something. */
  register(showing: () => boolean = () => true): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run(showing).finally(() => (this.running = null));
    return this.running;
  }

  private async run(showing: () => boolean): Promise<void> {
    do {
      this.again = false;
      const account = this.session.accountId();
      if (!account || this.waiting(account).length === 0) return;
      this.late = false;
      await this.alone(account, async () => {
        this.follow();
        for (const tv of this.waiting(account)) await this.registerOne(account, tv, showing);
      }).catch(() => undefined);
      if (!this.current(account)) continue;
      if (this.late) this.miss();
      else this._missed.set(0);
    } while (this.again);
  }

  /** The account could not be reached now. It only counts while a TV of this phone waits to enter it. */
  miss(): void {
    const account = this.session.accountId();
    if (account && this.waiting(account).length > 0) this._missed.update((times) => times + 1);
  }

  /** The person is still connecting this TV and may say which one it is. Call the answer when that ends. */
  hold(nativeId: string): () => void {
    this.held.set(nativeId, (this.held.get(nativeId) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.held.set(nativeId, (this.held.get(nativeId) ?? 1) - 1);
    };
  }

  /** The person opened the list of TVs, where a closed question comes back once. Call the answer when it closes. */
  listOpened(): () => void {
    const account = this.session.accountId();
    const answers = this.answers(account);
    const closed = Object.keys(answers).filter((id) => answers[id] === 'later');
    const mine = new Set(closed);
    this.reopened = mine;
    return () => {
      if (this.reopened === mine) this.reopened = null;
    };
  }

  /** The TVs of this phone that may enter the account now. */
  private waiting(account: string): readonly PhoneTv[] {
    if (!this.current(account) || !this.phones.savesInAccount()) return [];
    const answers = this.answers(account);
    return this.phones
      .onlyHere()
      .filter(
        ({ nativeId }) =>
          !this.held.get(nativeId) &&
          !this.refused.has(`${account}.${nativeId}`) &&
          (answers[nativeId] !== 'later' || this.reopened?.has(nativeId)),
      );
  }

  /** One page at a time. Without the locks of the browser, the server still knows the TV by its hash. */
  private alone(account: string, work: () => Promise<void>): Promise<void> {
    const locks = this.win?.navigator.locks;
    return locks ? locks.request(`${ANSWERS_KEY}.${account}`, work) : work();
  }

  private current(account: string): boolean {
    return this.session.accountId() === account;
  }

  private async registerOne(account: string, tv: PhoneTv, showing: () => boolean): Promise<void> {
    const { nativeId, name, kind } = tv;
    const deviceHash = await this.phones.accountHash(nativeId);
    if (!deviceHash || !this.isHere(account, nativeId)) return;
    const body = { name, family: kind, deviceHash };
    if (this.answers(account)[nativeId] === 'other') {
      await this.send(account, nativeId, { ...body, separate: true });
      return;
    }
    const known = await this.send(account, nativeId, body);
    if (!known || !showing()) return;
    this.reopened?.delete(nativeId);
    const answer = await this.ask(known);
    if (!this.isHere(account, nativeId)) return;
    if (answer === 'same') {
      this.settle(nativeId, known, false);
      return;
    }
    this.keepAnswer(account, nativeId, answer ?? 'later');
    if (answer === 'other') await this.send(account, nativeId, { ...body, separate: true });
  }

  /** Answers with the TV the account already has, when the person has to say if it is the same. */
  private async send(
    account: string,
    nativeId: string,
    body: AddFromPhone,
  ): Promise<TvSummary | null> {
    const result = await this.injector.get(TvAddApi).register(body);
    // Another page may have finished it, or the person may have left the account or forgotten the TV.
    if (this.current(account)) this.follow();
    if (!this.isHere(account, nativeId)) return null;
    if (result.outcome === 'added') this.settle(nativeId, result.tv, true);
    if (result.outcome === 'later') this.late = true;
    if (result.outcome === 'refused') this.refused.add(`${account}.${nativeId}`);
    if (result.outcome !== 'known') return null;
    const known = this.selection.tvs()?.find((item) => item.id === result.tvId);
    // A TV with no name to show is nothing to ask about.
    if (!known) this.refused.add(`${account}.${nativeId}`);
    return known ?? null;
  }

  /** The TV is still only of this phone, in this account. */
  private isHere(account: string, nativeId: string): boolean {
    return (
      this.current(account) && this.phones.onlyHere().some((item) => item.nativeId === nativeId)
    );
  }

  /** What was kept by the id of this phone goes on by the id of the account. `fresh`: the account did not have this TV. */
  private settle(nativeId: string, tv: TvSummary, fresh: boolean): void {
    const account = this.session.accountId();
    const from = phoneTvId(nativeId);
    this.injector.get(TvPrefs).move(from, tv.id, fresh);
    if (tv.appOnly) this.carryLivre(from, tv.id);
    this.phones.move(nativeId, tv.id);
    this.selection.replace(from, this.phones.dress([tv])[0]);
    if (account) this.keepAnswer(account, nativeId, null);
  }

  /**
   * The list of the server says which records without a PC became another TV: what this device keeps by their ids goes on by the id
   * of that TV, and what it already has of that one wins. Whatever a closed page left undone is done by the next one.
   */
  followJoined(account: readonly TvSummary[]): void {
    const accountId = this.session.accountId();
    for (const tv of account) {
      for (const from of tv.joinedFrom ?? []) {
        // The server repeats the answer in every list.
        const key = `${accountId}.${from}`;
        if (this.carried.has(key)) continue;
        this.carried.add(key);
        this.injector.get(TvPrefs).move(from, tv.id, false, tv.isDefault);
        this.injector.get(LivrePhoneStore).join(from, tv.id);
        this.selection.replace(from, this.phones.dress([tv])[0]);
      }
    }
  }

  /** The settings of TV Livre of a TV without a PC live on this device. */
  private carryLivre(from: string, to: string): void {
    const store = this.injector.get(LivrePhoneStore);
    const kept = (tvId: string) => ({
      config: store.config(tvId),
      photo: store.photo(tvId) ?? undefined,
      changed: store.changed(tvId) || undefined,
    });
    const own = kept(from);
    if (sameContent(own, kept(''))) return;
    try {
      // First, because a photo may not fit twice.
      store.keep(from, { config: undefined, photo: undefined, changed: undefined });
      store.keep(to, own);
    } catch {
      // No room: TV Livre on the TV stays as it is, and this device starts from the usual settings.
    }
  }

  /** Reads the links again: a TV another page linked is, here too, the one of the account. */
  private follow(): void {
    const before: PhoneTvLinks = this.phones.linked();
    const own = this.phones.deviceTvs();
    this.phones.reread();
    for (const [nativeId, tvId] of Object.entries(this.phones.linked())) {
      const from = phoneTvId(nativeId);
      const device = own.find((tv) => tv.id === from);
      if (!device || !tvId || before[nativeId] !== null || isDeviceTv(tvId)) continue;
      const known = this.selection.tvs()?.find((tv) => tv.id === tvId);
      this.injector.get(TvPrefs).move(from, tvId, false);
      this.selection.replace(from, known ?? { ...device, id: tvId });
    }
  }

  private answers(account: string | null): Readonly<Record<string, Answer>> {
    if (!account) return {};
    try {
      const kept: unknown = JSON.parse(this.storage(account).read() ?? '');
      return kept && typeof kept === 'object' ? (kept as Record<string, Answer>) : {};
    } catch {
      return {};
    }
  }

  private keepAnswer(account: string, nativeId: string, answer: Answer | null): void {
    // Without an answer the TV leaves the text: `undefined` is not written.
    const answers = { ...this.answers(account), [nativeId]: answer ?? undefined };
    try {
      this.storage(account).write(JSON.stringify(answers));
    } catch {
      // No storage: the links do not last either, and the question may come back.
    }
  }

  private storage(account: string) {
    const key = `${ANSWERS_KEY}.${encodeURIComponent(account)}`;
    return {
      read: () => this.win?.localStorage.getItem(key),
      write: (text: string) => this.win?.localStorage.setItem(key, text),
    };
  }
}
