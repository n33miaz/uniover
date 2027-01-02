import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import {
  type UniOverTvPlugin,
  type UniOverTvAcceptNotice,
  type UniOverTvRef,
  type UniOverTvStatus,
  givesTvPermission,
  readUniOverTv,
} from '../../../../core/native/native-plugins';
import { SessionState } from '../../../../core/session/session-state';
import {
  type PhoneTvEnds,
  type PhoneTvLinks,
  phoneTvEndsStorageKey,
  phoneTvLinkedByOthers,
  phoneTvsStorageKey,
  readPhoneTvEnds,
  readPhoneTvLinks,
} from '../../../../core/status/phone-tv-storage';
import {
  TV_LIVRE_CAPABILITY,
  TV_LIVRE_SLEEP_NO_INSTALL_CAPABILITY,
} from '../../livre/data/livre-types';
import { TV_INPUTS_CAPABILITY } from '../tv-extras';
import { TV_CAPABILITY, type TvKind, type TvSummary, tvKind } from '../tv-types';
import { StepTimeout, withDeadline } from '../tv-add-flow-switch';
import { phoneErrorCode } from './phone-errors';

/** The same text, whoever made the objects. */
export const sameContent = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** How long the app may take to say what it has; and to open the session with a TV, which includes turning it on. */
export const PHONE_READ_MS = 10_000;
export const PHONE_WAKE_MS = 40_000;
/** Longer than the app waits for the slowest family: the packet, the last try to connect, the button and its answer. */
export const PHONE_POWER_ON_MS = 100_000;
export const PHONE_ACCEPT_RESULT_MS = 4_000;

const PHONE_PREFIX = 'phone:';
/** The longest wait of a timer in a browser; an end further than that is looked at again after it. */
const LONGEST_WAIT_MS = 2 ** 31 - 1;

export { type PhoneTvLinks, phoneTvEndsStorageKey, phoneTvsStorageKey };

/** The id, among the TVs of the account, of a TV that only this phone knows. */
export function phoneTvId(nativeId: string): string {
  return `${PHONE_PREFIX}${nativeId}`;
}

/** The id the app has for a TV only of this phone: the way back of `phoneTvId`. */
export function nativeIdOf(tvId: string): string {
  return tvId.slice(PHONE_PREFIX.length);
}

/** The TV is only of this phone: the account does not have it. */
export function isDeviceTv(tvId: string | null | undefined): boolean {
  return tvId?.startsWith(PHONE_PREFIX) === true;
}

/** The TVs of the account without a PC, as `TvSelection` knows them. */
const withoutPc = signal<readonly string[]>([]);

export function noteTvsWithoutPc(ids: readonly string[]): void {
  if (!sameContent(ids, withoutPc())) withoutPc.set(ids);
}

/** Only a phone reaches the TV, whether the account has it or not: no command for it goes to the server. */
export function isPhoneTv(tvId: string | null | undefined): boolean {
  return isDeviceTv(tvId) || (typeof tvId === 'string' && withoutPc().includes(tvId));
}

const UNKNOWN: UniOverTvStatus = {
  reachable: false,
  needsPairing: false,
  needsPermission: false,
  power: 'unknown',
  app: null,
  volume: null,
};

/** What a TV that accepted this phone by its debugging port also does. */
const ADB_FEATURES = ['apps', 'settings'];
/** The same, when the version of the app has them. */
const ADB_TOOLS = ['cleanup', 'livre', 'inputs'] as const;

const KIND_NAMES: Readonly<Record<TvKind, string>> = {
  android: 'Android TV',
  samsung: 'Samsung',
  roku: 'Roku',
};

export interface PhoneTv {
  readonly nativeId: string;
  /** The TV of the account it is, or the id of a TV only of this phone (`phoneTvId`). */
  readonly tvId: string;
  readonly name: string;
  readonly kind: TvKind;
  readonly features: readonly string[];
  readonly status: UniOverTvStatus;
  /** The phone already tried to reach it since the page opened. */
  readonly tried: boolean;
}

/** How a request to turn a TV on, carried by the phone, ended. */
export interface PhoneTurnOn {
  readonly kind: TvKind;
  /** What the TV said, or the code the app gave up with; `null` in a version of the app that does not tell. */
  readonly result: string | null;
}

/** The kind of TV a family of the app controls; `null` for one this page does not know. */
export function familyKind(family: string): TvKind | null {
  return family === 'adb' ? 'android' : tvKind(family);
}

const without = <T>(all: Readonly<Record<string, T>>, id: string): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

/** SHA-256 in hexadecimal digits, as the API takes it. */
const HASH = /^[0-9a-f]{64}$/;

/**
 * The TVs the app controls by itself, with no PC. The app keeps the pairing; this keeps, per account and only on this
 * device, which of them the account paired and which TV of the account each one is. The person makes that link: nothing
 * is joined by name. In a browser, and in an app without the plugin, there is nothing here.
 */
@Injectable({ providedIn: 'root' })
export class PhoneTvs {
  private readonly session = inject(SessionState);
  private readonly win = inject(DOCUMENT).defaultView;

  private readonly families = signal<ReadonlyMap<string, readonly string[]>>(new Map());
  private readonly natives = signal<readonly UniOverTvRef[]>([]);
  private readonly statuses = signal<Readonly<Record<string, UniOverTvStatus>>>({});
  /** The requests to turn a TV on still open, by native id: the app takes one at a time, whoever asked for it. */
  private readonly turning = signal<ReadonlyMap<string, Promise<PhoneTurnOn>>>(new Map());
  /** The wakes the app has not answered yet, even after the page stopped waiting: by native id, each with its `power`. */
  private readonly unanswered = new Map<string, readonly { readonly power: boolean }[]>();
  private readonly acceptances = signal<ReadonlyMap<string, UniOverTvAcceptNotice>>(new Map());
  private readonly links = linkedSignal<string | null, PhoneTvLinks>({
    source: () => this.session.accountId(),
    computation: (accountId) => this.read(accountId),
  });
  private readonly ends = linkedSignal<string | null, PhoneTvEnds>({
    source: () => this.session.accountId(),
    computation: (accountId) => this.readEnds(accountId),
  });
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  private loading: Promise<void> | null = null;
  /** An app that does not answer counts as one that refused, so nobody waits for it forever. */
  readMs = PHONE_READ_MS;
  wakeMs = PHONE_WAKE_MS;
  powerOnMs = PHONE_POWER_ON_MS;
  private readonly _unread = signal(false);

  /** The app could not read its TVs, which is not the same as having none: the next `start` asks again. */
  readonly unread = this._unread.asReadonly();
  /** A short request for this phone to be accepted on the selected TV. */
  acceptance(id: string): UniOverTvAcceptNotice | undefined {
    return this.acceptances().get(id);
  }

  /** What the app has is known, even if that is nothing. */
  private readonly _asked = signal(!this.present);
  readonly asked = this._asked.asReadonly();

  /** `null` until `start` finds an app that controls TVs. */
  readonly plugin = signal<UniOverTvPlugin | null>(null);
  /** The app can control some TV by itself. */
  readonly available = computed(() => this.plugin() !== null && this.families().size > 0);
  /** This version of the app says which TV of the account each one is, so a TV of this phone may enter the account. */
  readonly savesInAccount = computed(() => typeof this.plugin()?.accountHash === 'function');

  private readonly version = signal(0);
  /** This version of the app gives to a PC the permission of a Samsung TV. */
  readonly givesPermission = computed(() => {
    const plugin = this.plugin();
    return plugin !== null && givesTvPermission(plugin, this.version());
  });

  private readonly tvs = computed<readonly PhoneTv[]>(() => {
    const links = this.links();
    const plugin = this.plugin();
    const byAdb = [...ADB_FEATURES, ...ADB_TOOLS.filter((tool) => plugin?.[tool])];
    const tvs = this.natives().flatMap((tv): PhoneTv[] => {
      const kind = familyKind(tv.family);
      const features = this.families().get(tv.family);
      const link = links[tv.id];
      if (!kind || !features || link === undefined) return [];
      const status = this.statuses()[tv.id];
      return [
        {
          nativeId: tv.id,
          tvId: link ?? phoneTvId(tv.id),
          name: tv.name || KIND_NAMES[kind],
          kind,
          features: status?.adb === 'granted' ? [...features, ...byAdb] : features,
          status: status ?? UNKNOWN,
          tried: status !== undefined,
        },
      ];
    });
    // After a join two pairings may be of the same TV. The links are in the order of the pairings: the last one controls it.
    const last = new Map<string, string>();
    for (const id of Object.keys(links)) {
      const tv = tvs.find((item) => item.nativeId === id);
      if (tv) last.set(tv.tvId, id);
    }
    return tvs.filter((tv) => last.get(tv.tvId) === tv.nativeId);
  });

  /** This account paired some TV on this phone. */
  readonly any = computed(() => this.tvs().length > 0);

  /** The TVs only of this phone, as items of the list of the account. */
  readonly deviceTvs = computed<TvSummary[]>(
    () =>
      this.tvs()
        .filter((tv) => isDeviceTv(tv.tvId))
        .map(summaryOf),
    { equal: sameContent },
  );

  /** What this phone tells of the TVs of the account it paired, by their id. */
  readonly reached = computed<Readonly<Partial<Record<string, Partial<TvSummary>>>>>(
    () =>
      Object.fromEntries(
        this.tvs()
          .filter((tv) => !isDeviceTv(tv.tvId))
          .map((tv) => [tv.tvId, reachOf(tv)]),
      ),
    { equal: sameContent },
  );

  /** The app exists and has not been asked yet: `start` has something to wait for. */
  get present(): boolean {
    return this.win !== null && readUniOverTv(this.win) !== null;
  }

  /** Asks the app, once, what it can do and which TVs it has. Only a list it could not read is asked for again. */
  start(): Promise<void> {
    this.loading ??= this.load();
    return this.loading;
  }

  private async load(): Promise<void> {
    if (this.plugin() === null) await this.connect();
    await this.readList();
    this.waitForEnd();
    this._asked.set(true);
  }

  private async connect(): Promise<void> {
    const plugin = this.win && readUniOverTv(this.win);
    if (!plugin) return;
    try {
      const info = await withDeadline(plugin.info(), this.readMs);
      this.version.set(info.version);
      this.families.set(new Map(info.families.map((family) => [family.id, family.features])));
      plugin.addListener('tvState', (event) => this.put(event.id, event));
      plugin.addListener('tvAccept', (event) => {
        this.acceptances.update((events) => new Map(events).set(event.id, event));
        if (event.phase !== 'waiting') {
          setTimeout(() => {
            if (this.acceptance(event.id) !== event) return;
            this.acceptances.update((events) => {
              const next = new Map(events);
              next.delete(event.id);
              return next;
            });
          }, PHONE_ACCEPT_RESULT_MS);
        }
      });
      this.plugin.set(plugin);
    } catch (error) {
      // An app that refuses this page is, for the page, an app without the plugin.
      this.plugin.set(null);
      // One that did not answer may answer the next time.
      if (error instanceof StepTimeout) this.loading = null;
    }
  }

  private async readList(): Promise<void> {
    try {
      await this.reload();
    } catch {
      this._unread.set(true);
      this.loading = null;
    }
  }

  private async reload(): Promise<void> {
    const plugin = this.plugin();
    if (!plugin) return;
    const list = await withDeadline(plugin.list(), this.readMs);
    this._unread.set(false);
    this.natives.set(list.tvs.map(({ id, family, name }) => ({ id, family, name })));
    // Not reachable in the list only means that nobody tried yet.
    for (const tv of list.tvs) if (tv.reachable || tv.needsPairing) this.put(tv.id, tv);
  }

  private put(nativeId: string, status: UniOverTvStatus): void {
    const { reachable, needsPairing, needsPermission, power, mode } = status;
    const { app = null, volume = null, adb = null } = status;
    this.statuses.update((all) => ({
      ...all,
      [nativeId]: { reachable, needsPairing, needsPermission, power, mode, app, volume, adb },
    }));
  }

  /** The TV with this id of the list of the account, if this phone paired it. */
  find(tvId: string | null | undefined): PhoneTv | null {
    // A phone that slept may ask before its timer runs.
    if (this.hasEnded(tvId)) return null;
    return this.tvs().find((tv) => tv.tvId === tvId) ?? null;
  }

  /**
   * Who controls the TV `tvId`: this phone (`true`), because it paired the TV or only a phone reaches it, or the PC of the
   * TV. The one rule for every text that says why the TV does not answer.
   */
  controls(tvId: string | null | undefined): boolean {
    return isPhoneTv(tvId) || this.find(tvId)?.status.needsPairing === false;
  }

  /** The TV of the account that a TV of the app is; `null` when it is only of this phone. */
  linkedTo(nativeId: string): string | null {
    return this.links()[nativeId] ?? null;
  }

  /** The id, in the list, of the TV that a TV of the app is, also when it is only of this phone; `null` for none. */
  recordOf(nativeId: string): string | null {
    const link = this.links()[nativeId];
    return link === undefined ? null : (link ?? phoneTvId(nativeId));
  }

  /**
   * A TV of a search looks like the paired TV `old`: the app knows it is the same, or both have the same name. An older app
   * does not compare them, so only such a TV may be asked without the person choosing it.
   */
  looksLike(old: PhoneTv, found: UniOverTvRef): boolean {
    return found.id === old.nativeId || (found.name || KIND_NAMES[old.kind]) === old.name;
  }

  /** The app of this phone can pair a TV of this kind. */
  pairs(kind: TvKind | null): boolean {
    return [...this.families().keys()].some((family) => familyKind(family) === kind);
  }

  /** Which TV of the account in use the app says this is; `null` when it cannot say. */
  async accountHash(nativeId: string): Promise<string | null> {
    const account = this.session.accountId();
    if (!account || !this.savesInAccount()) return null;
    try {
      const { hash } = await withDeadline(
        this.plugin()!.accountHash!({ id: nativeId, account }),
        this.readMs,
      );
      return HASH.test(hash) ? hash : null;
    } catch {
      return null;
    }
  }

  /** The TVs only of this phone. */
  onlyHere(): readonly PhoneTv[] {
    return this.tvs().filter((tv) => isDeviceTv(tv.tvId));
  }

  /** Which TV of the account each TV of the app is now. */
  linked(): PhoneTvLinks {
    return this.links();
  }

  /**
   * The TV is the same one and its session goes on; from now on it is `tvId` of the account. Over another saved pairing of
   * that record only with `proven`: its certificate matches or the person confirmed. Says if it moved.
   */
  move(nativeId: string, tvId: string, proven = false): boolean {
    if (!proven && this.takesPlace(nativeId, tvId)) return false;
    const links = this.links();
    const replaced = Object.keys(links).filter((id) => id !== nativeId && links[id] === tvId);
    this.write({
      ...Object.fromEntries(Object.entries(links).filter(([id]) => !replaced.includes(id))),
      [nativeId]: tvId,
    });
    for (const id of replaced) void this.drop(id);
    return true;
  }

  /** Forgets, in the app, a pairing that `account` of this device did not save. */
  discard(nativeId: string, account = this.session.accountId()): void {
    const links = account === this.session.accountId() ? this.links() : this.read(account);
    if (links[nativeId] === undefined) void this.drop(nativeId);
  }

  /**
   * The one rule for every way of replacing a saved pairing: the app gives the id of a pairing it has only to a TV with
   * the same certificate. `saved`: the record already has a pairing and `nativeId` is none of them.
   */
  private takesPlace(
    nativeId: string,
    record: string,
    saved = Object.keys(this.links()).some((id) => this.recordOf(id) === record),
  ): boolean {
    return saved && this.recordOf(nativeId) !== record;
  }

  /** Asks the person about a device that takes the place of another one; without a yes it is forgotten. */
  private async confirmed(nativeId: string, confirm: () => Promise<boolean>): Promise<boolean> {
    if (await confirm()) return true;
    this.discard(nativeId);
    return false;
  }

  /** Another page of this device may have changed the links. */
  reread(): void {
    const accountId = this.session.accountId();
    const kept = this.read(accountId);
    // Nothing kept is a device without storage: what this page knows still counts.
    if (!sameContent(kept, {}) && !sameContent(kept, this.links())) this.links.set(kept);
  }

  /** The list of the account with what this phone tells of the TVs that only a phone reaches. */
  dress(list: readonly TvSummary[]): TvSummary[] {
    const reached = this.reached();
    return list.map((tv) => {
      if (!tv.appOnly || isDeviceTv(tv.id)) return tv;
      // `null` is a TV this phone tells nothing about: nobody else can.
      return { ...tv, online: false, link: null, capabilities: [], ...reached[tv.id] };
    });
  }

  /** Opens the session with the TV, which one being turned on already does. Tells if the phone reaches it. */
  async open(tvId: string | null): Promise<boolean> {
    const tv = this.find(tvId);
    const plugin = this.plugin();
    if (tv && plugin) {
      const turning = this.turning().get(tv.nativeId);
      // A probe next to an overdue request to turn the TV on would give up and hand the TV to the PC.
      if (turning) await turning;
      else if (!this.powering(tv.nativeId)) await this.wake(plugin, tv, false);
    }
    return this.reaches(tvId);
  }

  /** The same for a person who asked to turn the TV on; `null` for a TV this phone did not pair. */
  async turnOn(tvId: string | null): Promise<PhoneTurnOn | null> {
    const tv = this.find(tvId);
    const plugin = this.plugin();
    if (!tv || !plugin) return null;
    const id = tv.nativeId;
    const open = this.turning().get(id);
    if (open) return open;
    // The app may still press the button for the earlier request.
    if (this.powering(id)) return { kind: tv.kind, result: 'uncertain' };
    const request = this.wake(plugin, tv, true).finally(() =>
      this.turning.update((all) => new Map([...all].filter(([key]) => key !== id))),
    );
    this.turning.update((all) => new Map(all).set(id, request));
    return request;
  }

  /** The app is turning the TV on, and the wait for it has not ended. */
  turningOn(tvId: string | null): boolean {
    const id = this.find(tvId)?.nativeId;
    return id !== undefined && this.turning().has(id);
  }

  /** The app has not answered some wake of the TV, whether or not the page still waits for it. */
  waking(tvId: string | null): boolean {
    const id = this.find(tvId)?.nativeId;
    return id !== undefined && this.unanswered.has(id);
  }

  /** The same, only for a request to turn the TV on. */
  overdue(tvId: string | null): boolean {
    const id = this.find(tvId)?.nativeId;
    return id !== undefined && this.powering(id);
  }

  private powering(nativeId: string): boolean {
    return this.unanswered.get(nativeId)?.some((wake) => wake.power) === true;
  }

  private ask(
    plugin: UniOverTvPlugin,
    id: string,
    power: boolean,
  ): Promise<Awaited<ReturnType<UniOverTvPlugin['wake']>>> {
    const answer = plugin.wake({ id, power });
    const wake = { power };
    this.unanswered.set(id, [...(this.unanswered.get(id) ?? []), wake]);
    const release = () => {
      const left = this.unanswered.get(id)!.filter((other) => other !== wake);
      if (left.length > 0) this.unanswered.set(id, left);
      else this.unanswered.delete(id);
    };
    void answer.then(release, release);
    return answer;
  }

  reaches(tvId: string | null): boolean {
    return this.find(tvId)?.status.reachable === true;
  }

  private async wake(plugin: UniOverTvPlugin, tv: PhoneTv, power: boolean): Promise<PhoneTurnOn> {
    try {
      const status = await withDeadline(
        this.ask(plugin, tv.nativeId, power),
        power ? this.powerOnMs : this.wakeMs,
      );
      this.put(tv.nativeId, status);
      return { kind: tv.kind, result: status.turnOn ?? null };
    } catch (error) {
      // The end of the wait does not stop the app, which may still turn the TV on.
      const code = error instanceof StepTimeout ? 'uncertain' : phoneErrorCode(error);
      this.put(tv.nativeId, {
        ...UNKNOWN,
        needsPairing: code === 'not_paired',
        needsPermission: code === 'permission',
      });
      return { kind: tv.kind, result: code };
    }
  }

  /**
   * Keeps a TV that accepted this phone, as `tvId` of the account or, with `null`, as one of its own. A TV paired again
   * stays what it was. Another device over the saved pairing of `tvId` needs `confirm`; says if the TV was kept.
   */
  async keep(
    tv: UniOverTvRef,
    tvId: string | null,
    confirm: () => Promise<boolean> = () => Promise.resolve(false),
  ): Promise<boolean> {
    if (tvId && this.takesPlace(tv.id, tvId) && !(await this.confirmed(tv.id, confirm))) {
      return false;
    }
    await this.save(tv, tvId);
    return true;
  }

  private async save(tv: UniOverTvRef, tvId: string | null): Promise<void> {
    const links = this.links();
    // The TV of the account may have been another device here until now.
    const kept = Object.entries(links).filter(
      ([id, link]) => id === tv.id || !tvId || link !== tvId,
    );
    const replaced = Object.keys(links).filter((id) => !kept.some(([other]) => other === id));
    // At the end even if it was there: this is now the newest pairing.
    this.write({
      ...without(Object.fromEntries(kept), tv.id),
      [tv.id]: tvId ?? links[tv.id] ?? null,
    });
    this.statuses.update((all) => without(all, tv.id));
    for (const id of replaced) await this.drop(id);
    await this.readList();
  }

  /**
   * Takes the place of a TV that needed a new pairing. Without a yes for another device the old pairing stays, and the
   * answer is `null`.
   */
  async replace(
    old: PhoneTv,
    tv: UniOverTvRef,
    confirm: () => Promise<boolean>,
  ): Promise<string | null> {
    if (this.takesPlace(tv.id, old.tvId, true) && !(await this.confirmed(tv.id, confirm))) {
      return null;
    }
    const tvId = isDeviceTv(old.tvId) ? null : old.tvId;
    await this.save(tv, tvId);
    if (old.nativeId !== tv.id) {
      this.write(without(this.links(), old.nativeId));
      await this.drop(old.nativeId);
    }
    return tvId ?? phoneTvId(tv.id);
  }

  /**
   * The list of the account just came from the server: a linked TV that left it is forgotten by the app too. `before` are the
   * links of when the list was asked for: it says nothing of a TV linked after that. A record joined to another TV did not leave.
   */
  reconcile(account: readonly TvSummary[], before: PhoneTvLinks = this.links()): void {
    this.keepEnds(account);
    this.followJoined(account);
    this.unlink(
      ([id, tvId]) => tvId !== null && before[id] === tvId && !account.some((tv) => tv.id === tvId),
    );
  }

  /**
   * In one write, so a page that dies on the way leaves the old link or the new one, and the next list finishes it. A TV that this
   * phone also paired by its own keeps both pairings.
   */
  private followJoined(account: readonly TvSummary[]): void {
    const into = new Map(
      account.flatMap((tv) => (tv.joinedFrom ?? []).map((from) => [from, tv.id] as const)),
    );
    const links = this.links();
    const moved = Object.fromEntries(
      Object.entries(links).map(([id, tvId]) => [id, into.get(tvId ?? '') ?? tvId]),
    );
    if (!sameContent(moved, links)) this.write(moved);
  }

  private hasEnded(tvId: string | null | undefined): boolean {
    const end = tvId ? this.ends()[tvId] : undefined;
    return end !== undefined && Date.now() >= end;
  }

  /** What a family shared ended: this phone stops using the TV and the app forgets it, with or without the server. */
  private forgetEnded(): void {
    this.unlink(([, tvId]) => this.hasEnded(tvId));
    this.waitForEnd();
  }

  /** Waits for the next end among the linked TVs. `find` compares the instant too, so a late timer gives nothing. */
  private waitForEnd(): void {
    clearTimeout(this.endTimer);
    const linked = Object.values(this.links());
    const ends = Object.entries(this.ends()).flatMap(([id, end]) =>
      linked.includes(id) ? [end] : [],
    );
    if (ends.length === 0) return;
    const wait = Math.min(Math.max(Math.min(...ends) - Date.now(), 0), LONGEST_WAIT_MS);
    this.endTimer = setTimeout(() => this.forgetEnded(), wait);
  }

  private unlink(leaves: (link: [string, string | null]) => boolean): void {
    const links = this.links();
    const gone = Object.entries(links).filter(leaves);
    if (gone.length === 0) return;
    this.write(
      Object.fromEntries(
        Object.entries(links).filter((entry) => !gone.some(([id]) => id === entry[0])),
      ),
    );
    for (const [id] of gone) void this.drop(id);
  }

  /**
   * The app forgets a TV this account left, unless another account of this phone paired it too: the permission the TV gave
   * is one for all of them.
   */
  private async drop(nativeId: string): Promise<void> {
    if (this.pairedByAny(nativeId)) return;
    this.natives.update((all) => all.filter((tv) => tv.id !== nativeId));
    const plugin = this.plugin();
    if (!plugin) return;
    try {
      await withDeadline(plugin.forget({ id: nativeId }), this.readMs);
    } catch {
      // The link is already gone, so no account of this device uses it.
    }
  }

  /** The links in use come from memory, which also counts without storage; the ones of the other accounts, from there. */
  private pairedByAny(nativeId: string): boolean {
    return (
      this.links()[nativeId] !== undefined ||
      phoneTvLinkedByOthers(this.win, nativeId, this.session.accountId())
    );
  }

  private keepEnds(account: readonly TvSummary[]): void {
    const ends = Object.fromEntries(
      account.flatMap(({ id, until }) => {
        const end = until ? Date.parse(until) : NaN;
        return Number.isNaN(end) ? [] : [[id, end]];
      }),
    );
    if (sameContent(ends, this.ends())) return;
    this.ends.set(ends);
    this.waitForEnd();
    const accountId = this.session.accountId();
    if (!accountId) return;
    try {
      this.win?.localStorage.setItem(phoneTvEndsStorageKey(accountId), JSON.stringify(ends));
    } catch {
      // no storage: it lasts until the page reloads
    }
  }

  private readEnds(accountId: string | null): PhoneTvEnds {
    return accountId ? readPhoneTvEnds(this.win, accountId) : {};
  }

  private read(accountId: string | null): PhoneTvLinks {
    return accountId ? readPhoneTvLinks(this.win, accountId) : {};
  }

  private write(links: PhoneTvLinks): void {
    this.links.set(links);
    this.waitForEnd();
    const accountId = this.session.accountId();
    if (!accountId) return;
    try {
      this.win?.localStorage.setItem(phoneTvsStorageKey(accountId), JSON.stringify(links));
    } catch {
      // no storage: it lasts until the page reloads
    }
  }
}

/** How the TV is for this phone, in the shape the list of the account has for a TV with a PC. */
function reachOf(tv: PhoneTv): Pick<TvSummary, 'online' | 'link' | 'capabilities'> {
  const has = (feature: string) => tv.features.includes(feature);
  return {
    online: tv.status.reachable,
    link: tv.status.reachable ? 'ready' : 'tv_unresponsive',
    capabilities: [
      ...(has('text') ? [TV_CAPABILITY.text] : []),
      ...(has('settings') ? [TV_CAPABILITY.settingsOpen] : []),
      ...(has('cleanup') ? [TV_CAPABILITY.adb] : []),
      ...(has('inputs') ? [TV_INPUTS_CAPABILITY] : []),
      ...(has('livre') ? [TV_LIVRE_CAPABILITY, TV_LIVRE_SLEEP_NO_INSTALL_CAPABILITY] : []),
    ],
  };
}

function summaryOf(tv: PhoneTv): TvSummary {
  return {
    id: tv.tvId,
    name: tv.name,
    isDefault: false,
    agentSlug: null,
    kind: tv.kind,
    appOnly: true,
    ...reachOf(tv),
  };
}
