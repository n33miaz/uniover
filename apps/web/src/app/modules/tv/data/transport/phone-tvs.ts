import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import {
  type UniOverTvPlugin,
  type UniOverTvRef,
  type UniOverTvStatus,
  readUniOverTv,
} from '../../../../core/native/native-plugins';
import { SessionState } from '../../../../core/session/session-state';
import {
  TV_LIVRE_CAPABILITY,
  TV_LIVRE_SLEEP_NO_INSTALL_CAPABILITY,
} from '../../livre/data/livre-types';
import { TV_CAPABILITY, type TvKind, type TvSummary, tvKind } from '../tv-types';
import { phoneErrorCode } from './phone-errors';

const PHONE_PREFIX = 'phone:';
const LINKS_KEY = 'uniover.tv.phone';

/** Where the TVs this account paired on this device are, each one with the TV of the account it is. */
export function phoneTvsStorageKey(accountId: string): string {
  return `${LINKS_KEY}.${encodeURIComponent(accountId)}`;
}

/** The id, among the TVs of the account, of a TV that only this phone knows. */
export function phoneTvId(nativeId: string): string {
  return `${PHONE_PREFIX}${nativeId}`;
}

export function isPhoneTv(tvId: string | null | undefined): boolean {
  return tvId?.startsWith(PHONE_PREFIX) === true;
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
const ADB_TOOLS = ['cleanup', 'livre'] as const;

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

/** The kind of TV a family of the app controls; `null` for one this page does not know. */
export function familyKind(family: string): TvKind | null {
  return family === 'adb' ? 'android' : tvKind(family);
}

/** Native id → TV of the account, or `null` for a TV only of this phone. */
type Links = Readonly<Record<string, string | null>>;

const without = <T>(all: Readonly<Record<string, T>>, id: string): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

const sameContent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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
  private readonly links = linkedSignal<string | null, Links>({
    source: () => this.session.accountId(),
    computation: (accountId) => this.read(accountId),
  });
  private loading: Promise<void> | null = null;
  private readonly _unread = signal(false);

  /** The app could not read its TVs, which is not the same as having none: the next `start` asks again. */
  readonly unread = this._unread.asReadonly();

  /** `null` until `start` finds an app that controls TVs. */
  readonly plugin = signal<UniOverTvPlugin | null>(null);
  /** The app can control some TV by itself. */
  readonly available = computed(() => this.plugin() !== null && this.families().size > 0);

  private readonly tvs = computed<readonly PhoneTv[]>(() => {
    const links = this.links();
    const plugin = this.plugin();
    const byAdb = [...ADB_FEATURES, ...ADB_TOOLS.filter((tool) => plugin?.[tool])];
    return this.natives().flatMap((tv): PhoneTv[] => {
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
  });

  /** This account paired some TV on this phone. */
  readonly any = computed(() => this.tvs().length > 0);

  /** The TVs only of this phone, as items of the list of the account. */
  readonly deviceTvs = computed<TvSummary[]>(
    () =>
      this.tvs()
        .filter((tv) => isPhoneTv(tv.tvId))
        .map(summaryOf),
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
  }

  private async connect(): Promise<void> {
    const plugin = this.win && readUniOverTv(this.win);
    if (!plugin) return;
    try {
      const info = await plugin.info();
      this.families.set(new Map(info.families.map((family) => [family.id, family.features])));
      plugin.addListener('tvState', (event) => this.put(event.id, event));
      this.plugin.set(plugin);
    } catch {
      // An app that refuses this page is, for the page, an app without the plugin.
      this.plugin.set(null);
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
    const list = await this.plugin()?.list();
    if (!list) return;
    this._unread.set(false);
    this.natives.set(list.tvs.map(({ id, family, name }) => ({ id, family, name })));
    // Not reachable in the list only means that nobody tried yet.
    for (const tv of list.tvs) if (tv.reachable || tv.needsPairing) this.put(tv.id, tv);
  }

  private put(nativeId: string, status: UniOverTvStatus): void {
    const { reachable, needsPairing, needsPermission, power } = status;
    const { app = null, volume = null, adb = null } = status;
    this.statuses.update((all) => ({
      ...all,
      [nativeId]: { reachable, needsPairing, needsPermission, power, app, volume, adb },
    }));
  }

  /** The TV with this id of the list of the account, if this phone paired it. */
  find(tvId: string | null | undefined): PhoneTv | null {
    return this.tvs().find((tv) => tv.tvId === tvId) ?? null;
  }

  /** The TV of the account that a TV of the app is; `null` when it is only of this phone. */
  linkedTo(nativeId: string): string | null {
    return this.links()[nativeId] ?? null;
  }

  /** Opens the session with the TV. `power` when the person asked to turn it on. Tells if the phone reaches it. */
  async open(tvId: string | null, power = false): Promise<boolean> {
    const tv = this.find(tvId);
    const plugin = this.plugin();
    if (!tv || !plugin) return false;
    try {
      this.put(tv.nativeId, await plugin.wake({ id: tv.nativeId, power }));
    } catch (error) {
      const code = phoneErrorCode(error);
      this.put(tv.nativeId, {
        ...UNKNOWN,
        needsPairing: code === 'not_paired',
        needsPermission: code === 'permission',
      });
    }
    return this.find(tvId)?.status.reachable === true;
  }

  /**
   * Keeps a TV that accepted this phone, as `tvId` of the account or, with `null`, as one of its own. A TV paired again
   * stays what it was.
   */
  async keep(tv: UniOverTvRef, tvId: string | null): Promise<void> {
    const links = this.links();
    // The TV of the account may have been another device here until now.
    const kept = Object.entries(links).filter(
      ([id, link]) => id === tv.id || !tvId || link !== tvId,
    );
    const replaced = Object.keys(links).filter((id) => !kept.some(([other]) => other === id));
    this.write({ ...Object.fromEntries(kept), [tv.id]: tvId ?? links[tv.id] ?? null });
    this.statuses.update((all) => without(all, tv.id));
    for (const id of replaced) await this.drop(id);
    await this.readList();
  }

  /** Takes the place of a TV that needed a new pairing, whatever id the app gave it now. */
  async replace(old: PhoneTv, tv: UniOverTvRef): Promise<string> {
    const tvId = isPhoneTv(old.tvId) ? null : old.tvId;
    await this.keep(tv, tvId);
    if (old.nativeId !== tv.id) {
      this.write(without(this.links(), old.nativeId));
      await this.drop(old.nativeId);
    }
    return tvId ?? phoneTvId(tv.id);
  }

  /** The list of the account just came from the server: a linked TV that left it is forgotten by the app too. */
  reconcile(account: readonly TvSummary[]): void {
    const links = this.links();
    const gone = Object.entries(links).filter(
      ([, tvId]) => tvId !== null && !account.some((tv) => tv.id === tvId),
    );
    if (gone.length === 0) return;
    this.write(
      Object.fromEntries(
        Object.entries(links).filter((entry) => !gone.some(([id]) => id === entry[0])),
      ),
    );
    for (const [id] of gone) void this.drop(id);
  }

  private async drop(nativeId: string): Promise<void> {
    this.natives.update((all) => all.filter((tv) => tv.id !== nativeId));
    try {
      await this.plugin()?.forget({ id: nativeId });
    } catch {
      // The link is already gone, so no account of this device uses it.
    }
  }

  private read(accountId: string | null): Links {
    if (!accountId) return {};
    try {
      const raw = this.win?.localStorage.getItem(phoneTvsStorageKey(accountId));
      const stored: unknown = raw ? JSON.parse(raw) : null;
      if (!stored || typeof stored !== 'object') return {};
      return Object.fromEntries(
        Object.entries(stored).filter(([, tvId]) => tvId === null || typeof tvId === 'string'),
      );
    } catch {
      return {};
    }
  }

  private write(links: Links): void {
    this.links.set(links);
    const accountId = this.session.accountId();
    if (!accountId) return;
    try {
      this.win?.localStorage.setItem(phoneTvsStorageKey(accountId), JSON.stringify(links));
    } catch {
      // no storage: it lasts until the page reloads
    }
  }
}

function summaryOf(tv: PhoneTv): TvSummary {
  const has = (feature: string) => tv.features.includes(feature);
  return {
    id: tv.tvId,
    name: tv.name,
    isDefault: false,
    agentSlug: null,
    kind: tv.kind,
    online: tv.status.reachable,
    link: tv.status.reachable ? 'ready' : 'tv_unresponsive',
    capabilities: [
      ...(has('text') ? [TV_CAPABILITY.text] : []),
      ...(has('settings') ? [TV_CAPABILITY.settingsOpen] : []),
      ...(has('cleanup') ? [TV_CAPABILITY.adb] : []),
      ...(has('livre') ? [TV_LIVRE_CAPABILITY, TV_LIVRE_SLEEP_NO_INSTALL_CAPABILITY] : []),
    ],
  };
}
