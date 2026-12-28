import {
  Injectable,
  Injector,
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
} from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcReturn } from '../../../core/direct/pc-return';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { type PcScope, readScopes, sharedCapabilities } from './pc-scopes';
import { type PcAccepted, type PcAccess, PcShareApi } from './pc-share-api';

/** Per account on this device: the computers shared with it, so the first frame already hides what cannot be used. */
export const PC_SHARED_KEY = 'uniover.pc.shared.v1';

/** What the person lost while using it: the whole computer, or only its screen. */
export interface PcAccessEnded {
  readonly what: 'pc' | 'screen';
  readonly name: string;
}

function storageKey(accountId: string): string {
  return `${PC_SHARED_KEY}.${encodeURIComponent(accountId)}`;
}

function remembered(accountId: string | null): readonly PcAccess[] {
  if (accountId === null) return [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(accountId)) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item: unknown): PcAccess[] => {
      const { id, name, ownerName, until, scopes } = (item ?? {}) as Record<string, unknown>;
      if (typeof id !== 'string' || typeof name !== 'string') return [];
      const owner = typeof ownerName === 'string' ? ownerName : '';
      const end = typeof until === 'string' ? until : undefined;
      const access = { id, name, shared: true, ownerName: owner, until: end };
      return [{ ...access, scopes: readScopes(scopes) }];
    });
  } catch {
    return [];
  }
}

/**
 * Whose is each computer in the person's list and what they can do with it. The state of the PC says it for the one in use;
 * the list, with the owners' names, is read here on its own: once for a list this page has not seen, and again with every
 * state while the one in use is somebody else's, because its owner may change the access at any time. The API refuses what is
 * not allowed; this only keeps it off the screen.
 */
@Injectable({ providedIn: 'root' })
export class PcSharing {
  /** Only when it is used: the remote exists before anything is asked. */
  private readonly injector = inject(Injector);
  private readonly availability = inject(PcAvailability);
  private readonly choice = inject(PcChoice);
  private readonly session = inject(SessionState);

  private readonly list = linkedSignal<string | null, readonly PcAccess[]>({
    source: () => this.session.accountId(),
    computation: (accountId) => remembered(accountId),
  });
  private readonly lost = linkedSignal<string | null, PcAccessEnded | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  /** The computers of the last list the API gave to this account; `null` before the first. */
  private readonly listed = linkedSignal<string | null, ReadonlySet<string> | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  /** The shared computer in use at the last state, to notice when it leaves the list. */
  private readonly using = linkedSignal<string | null, PcAccess | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  private order = 0;

  readonly shared = computed(() => this.list().filter((pc) => pc.shared));
  /** The computer in use, when it is somebody else's. */
  readonly inUse = computed<PcAccess | null>(() => {
    const shared = this.shared();
    const pcs = this.availability.status()?.pcs ?? [];
    if (shared.length === 0 && !pcs.some((pc) => pc.shared)) return null;
    const id = this.availability.inUse();
    const listed = shared.find((pc) => pc.id === id) ?? null;
    const told = pcs.find((pc) => pc.id === id);
    if (!id || !told?.scopes) return listed;
    if (!told.shared) return null;
    const ownerName = listed?.ownerName ?? '';
    return { id, name: told.name, shared: true, ownerName, scopes: readScopes(told.scopes) };
  });
  /** The access that ended with the remote open, until the person dismisses the notice. */
  readonly ended = this.lost.asReadonly();

  constructor() {
    effect(() => {
      const pcs = this.availability.status()?.pcs ?? [];
      untracked(() => {
        if (this.worthReading(pcs.flatMap(({ id }) => (id === undefined ? [] : [id])))) {
          void this.refresh();
        }
      });
    });
    effect(() => {
      const status = this.availability.status();
      const now = this.inUse();
      if (status) untracked(() => this.follow(now));
    });
  }

  /** What the person can do with the PC in use. Their own has no limit, nor one the API said nothing about. */
  can(scope: PcScope): boolean {
    return this.inUse()?.scopes.includes(scope) ?? true;
  }

  /** What the PC in use declares, less what was not shared. */
  limit(capabilities: readonly string[]): readonly string[] {
    const pc = this.inUse();
    return pc ? sharedCapabilities(capabilities, pc.scopes) : capabilities;
  }

  find(id: string | undefined): PcAccess | null {
    return this.shared().find((pc) => pc.id === id) ?? null;
  }

  async refresh(): Promise<void> {
    const accountId = this.session.accountId();
    const order = ++this.order;
    try {
      const list = await this.api().list();
      if (accountId !== this.session.accountId() || order !== this.order) return;
      this.listed.set(new Set(list.map(({ id }) => id)));
      this.keep(list);
    } catch {
      // No answer: what was known stays, and the next state asks again.
    }
  }

  /** The person accepted a link: the computer comes into use with its limits already known. */
  async accepted(pc: PcAccepted, ownerName: string): Promise<void> {
    this.order++;
    const access = { id: pc.pcId, name: pc.name, shared: true, ownerName, scopes: pc.scopes };
    this.keep([...this.list().filter(({ id }) => id !== pc.pcId), access]);
    this.lost.set(null);
    await this.availability.use({ id: pc.pcId, name: pc.name });
  }

  /** The person gives a computer back; nothing has to be told about it afterwards. */
  async leave(id: string): Promise<void> {
    await this.api().leave(id);
    this.order++;
    if (this.using()?.id === id) this.using.set(null);
    this.keep(this.list().filter((pc) => pc.id !== id));
    this.injector.get(PcReturn).giveUp();
    if (this.choice.id() === id) {
      this.choice.forget();
      this.choice.dismissRemoved();
    }
    await this.availability.refresh();
  }

  /** The screen was open and its owner took it back. */
  screenEnded(): void {
    const pc = this.inUse();
    if (pc && !pc.scopes.includes('screen')) this.lost.set({ what: 'screen', name: pc.name });
  }

  dismissEnded(): void {
    this.lost.set(null);
    this.choice.dismissRemoved();
  }

  private api(): PcShareApi {
    return this.injector.get(PcShareApi);
  }

  private worthReading(ids: readonly string[]): boolean {
    const listed = this.listed();
    if (ids.length === 0) return false;
    return listed === null || this.inUse() !== null || ids.some((id) => !listed.has(id));
  }

  private follow(now: PcAccess | null): void {
    const before = this.using();
    const listed = this.availability.status()?.pcs?.some(({ id }) => id === before?.id) ?? false;
    if (before && !listed && now?.id !== before.id) {
      this.using.set(now);
      void this.confirmEnded(before);
    } else if (now || before?.id !== this.availability.inUse()) {
      this.using.set(now);
    }
  }

  /** A server that has just started may not know the PC yet: only its own word about this PC ends the access. */
  private async confirmEnded(pc: PcAccess): Promise<void> {
    const accountId = this.session.accountId();
    if (this.choice.removed()?.id !== pc.id && !(await this.api().isGone(pc.id))) return;
    if (accountId !== this.session.accountId()) return;
    this.keep(this.list().filter(({ id }) => id !== pc.id));
    this.lost.set({ what: 'pc', name: pc.name });
  }

  private keep(list: readonly PcAccess[]): void {
    this.list.set(list);
    const accountId = this.session.accountId();
    if (accountId === null) return;
    try {
      const shared = list.filter((pc) => pc.shared);
      if (shared.length === 0) localStorage.removeItem(storageKey(accountId));
      else localStorage.setItem(storageKey(accountId), JSON.stringify(shared));
    } catch {
      // No storage: the next visit learns it from the API.
    }
  }
}
