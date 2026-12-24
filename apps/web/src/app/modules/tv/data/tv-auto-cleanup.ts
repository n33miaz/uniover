import { DOCUMENT } from '@angular/common';
import {
  type DestroyRef,
  Injectable,
  InjectionToken,
  Injector,
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
} from '@angular/core';
import type { UniOverTvCleanup, UniOverTvPlugin } from '../../../core/native/native-plugins';
import { SessionState } from '../../../core/session/session-state';
import { TvAccess } from './tv-access';
import { TvStore } from './tv-store';
import { PhoneTools } from './transport/phone-tools';
import { type PhoneTv, PhoneTvs, isPhoneTv } from './transport/phone-tvs';

/** With less than this free the TV is short of memory: the number the agent uses. */
export const AUTO_CLEANUP_LOW_MEMORY_MB = 160;
/** Without use for this long nobody is using the TV: the number of the agent (`COMMAND_QUIET_SECONDS`). */
export const AUTO_CLEANUP_QUIET_MS = 15 * 60_000;
/** With the remote open, how often the quiet time and the day are looked at again. */
const CHECK_MS = 60_000;
/** The last use is written at most this often: a key press must not wait for the storage. */
const SAVE_USE_MS = 60_000;

/** Milliseconds since 1970; the tests put their own. */
export const TV_AUTO_CLEANUP_CLOCK = new InjectionToken<() => number>('TV_AUTO_CLEANUP_CLOCK', {
  providedIn: 'root',
  factory: () => () => Date.now(),
});

/** The part of the app this needs. A version without it does nothing by itself. */
interface LightCleanup {
  /** Asks the open apps but `front` for memory back when less than `belowMb` is free. No memory after: it asked none. */
  cleanupLight?(options: { id: string; belowMb: number; front: string }): Promise<UniOverTvCleanup>;
}

export interface TvLastAutoCleanup {
  readonly at: number;
  readonly freedMb: number | null;
}

interface KeptTv {
  /** The local day the TV was last looked at, whether it needed the cleaning or not. */
  readonly day?: string;
  readonly usedAt?: number;
  readonly last?: TvLastAutoCleanup;
}

interface Kept {
  readonly off?: boolean;
  /** By native id, which stays when the TV enters the account. */
  readonly tvs?: Readonly<Partial<Record<string, KeptTv>>>;
}

/** Where this phone keeps the choice of the account and what was done on each TV. */
export function autoCleanupStorageKey(accountId: string): string {
  return `uniover.tv.auto-cleanup.${encodeURIComponent(accountId)}`;
}

/** The day on this phone: it turns at its midnight. */
function dayOf(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * The light cleaning the agent does by itself, for a TV that only this phone looks after: while the remote is open, at most
 * once a day, on a TV that already answered, is short of memory and was not used in the last minutes. It spares the app in
 * front, closes none and never opens the session of the remote.
 */
@Injectable({ providedIn: 'root' })
export class TvAutoCleanup {
  private readonly store = inject(TvStore);
  private readonly access = inject(TvAccess);
  private readonly tools = inject(PhoneTools);
  private readonly phones = inject(PhoneTvs);
  private readonly session = inject(SessionState);
  private readonly injector = inject(Injector);
  private readonly now = inject(TV_AUTO_CLEANUP_CLOCK);
  private readonly doc = inject(DOCUMENT);

  private readonly kept = linkedSignal<string | null, Kept>({
    source: () => this.session.accountId(),
    computation: (accountId) => this.read(accountId),
  });
  private readonly plugin = computed<LightCleanup | null>(() => {
    const plugin: (UniOverTvPlugin & LightCleanup) | null = this.phones.plugin();
    return typeof plugin?.cleanupLight === 'function' ? plugin : null;
  });
  /** The TV in use, when this phone looks after it: no agent is online for it. */
  private readonly tv = computed<PhoneTv | null>(() => {
    const tvId = this.store.selectedTv()?.id;
    const alone = isPhoneTv(tvId) || this.store.state()?.agentOnline === false;
    if (!alone || !this.plugin() || !this.access.cleanup()) return null;
    return this.tools.find('cleanup', tvId);
  });

  /** The last use seen on this page. */
  private use: { readonly id: string; readonly at: number } | null = null;
  /** What the TV last told, to notice what another remote changed. */
  private seen: { readonly id: string; readonly facts: readonly unknown[] } | null = null;

  /** The TV in use is one this phone may clean by itself. */
  readonly available = computed(() => this.tv() !== null);
  /** The choice of the person, on this phone: on until they turn it off. */
  readonly enabled = computed(() => this.kept().off !== true);
  /** The last automatic cleaning of the TV in use. */
  readonly last = computed(() => {
    const tv = this.tv();
    return (tv && this.kept().tvs?.[tv.nativeId]?.last) ?? null;
  });

  setEnabled(on: boolean): void {
    this.write({ ...this.kept(), off: !on });
  }

  /** From now until `page` ends. */
  start(page: DestroyRef): void {
    const used = () => this.noteUse();
    const options = { capture: true, passive: true };
    this.doc.addEventListener('pointerdown', used, options);
    this.doc.addEventListener('keydown', used, options);
    const timer = setInterval(() => this.check(), CHECK_MS);
    const watch = effect(
      () => {
        this.tv();
        this.enabled();
        untracked(() => {
          this.notice();
          this.check();
        });
      },
      { injector: this.injector },
    );
    page.onDestroy(() => {
      this.doc.removeEventListener('pointerdown', used, options);
      this.doc.removeEventListener('keydown', used, options);
      clearInterval(timer);
      watch.destroy();
    });
  }

  /** Another app, volume or power than the last one told: somebody is using the TV. Hearing it for the first time is not. */
  private notice(): void {
    const tv = this.tv();
    if (!tv) return;
    const { app, volume, power } = tv.status;
    const before = this.seen?.id === tv.nativeId ? this.seen.facts : [];
    const told = [app, volume, power === 'unknown' ? null : power];
    const facts = told.map((fact, index) => fact ?? before[index] ?? null);
    this.seen = { id: tv.nativeId, facts };
    if (facts.some((fact, index) => (before[index] ?? null) !== null && fact !== before[index])) {
      this.noteUse();
    }
  }

  private noteUse(): void {
    const id = this.tv()?.nativeId ?? this.phones.find(this.store.selectedTv()?.id)?.nativeId;
    if (!id) return;
    const at = this.now();
    this.use = { id, at };
    if (at - (this.kept().tvs?.[id]?.usedAt ?? 0) >= SAVE_USE_MS) this.keep(id, { usedAt: at });
  }

  private check(): void {
    const tv = this.tv();
    if (!tv || !this.enabled() || this.doc.visibilityState !== 'visible') return;
    const { reachable, power, app } = tv.status;
    if (!reachable || power !== 'on' || !app) return;
    const id = tv.nativeId;
    const now = this.now();
    const kept = this.kept().tvs?.[id];
    const usedAt = Math.max(kept?.usedAt ?? 0, this.use?.id === id ? this.use.at : 0);
    if (kept?.day === dayOf(now) || now - usedAt < AUTO_CLEANUP_QUIET_MS) return;
    // As in the agent, the day is done even when the cleaning is not needed or does not work.
    this.keep(id, { day: dayOf(now) });
    void this.clean(id, app);
  }

  private async clean(id: string, front: string): Promise<void> {
    const account = this.session.accountId();
    try {
      const report = await this.plugin()!.cleanupLight!({
        id,
        belowMb: AUTO_CLEANUP_LOW_MEMORY_MB,
        front,
      });
      if (typeof report.memoryAfterMb !== 'number' || this.session.accountId() !== account) return;
      this.keep(id, { last: { at: this.now(), freedMb: report.freedMb ?? null } });
    } catch {
      // Nobody asked for it, so nobody is told: the next day tries again.
    }
  }

  private keep(id: string, change: KeptTv): void {
    const kept = this.kept();
    this.write({ ...kept, tvs: { ...kept.tvs, [id]: { ...kept.tvs?.[id], ...change } } });
  }

  private read(accountId: string | null): Kept {
    if (!accountId) return {};
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(autoCleanupStorageKey(accountId));
      const stored: unknown = raw ? JSON.parse(raw) : null;
      return stored && typeof stored === 'object' ? stored : {};
    } catch {
      return {};
    }
  }

  private write(kept: Kept): void {
    this.kept.set(kept);
    const accountId = this.session.accountId();
    if (!accountId) return;
    try {
      this.doc.defaultView?.localStorage.setItem(
        autoCleanupStorageKey(accountId),
        JSON.stringify(kept),
      );
    } catch {
      // no storage: it lasts until the page reloads
    }
  }
}
