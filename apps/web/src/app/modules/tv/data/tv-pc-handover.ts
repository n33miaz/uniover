import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { PhoneTvs } from './transport/phone-tvs';
import { TvAccess } from './tv-access';
import { type AddPc, TvAddApi } from './tv-add-api';
import { TvPhoneAccess, worked } from './tv-phone-access';
import { TvSelection } from './tv-selection';
import type { TvSummary } from './tv-types';

export interface TvHandoverConfig {
  /** Off: the permission goes to a PC only when the person asks. */
  readonly enabled: boolean;
  /** How long one TV and one PC wait after each failure in a row; the last one repeats. */
  readonly waitsMs: readonly number[];
  /** How often an open page looks for a PC that was turned on or updated. */
  readonly lookMs: number;
}

const MINUTE = 60_000;

export const TV_HANDOVER_CONFIG = new InjectionToken<TvHandoverConfig>('TV_HANDOVER_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    enabled: true,
    waitsMs: [5, 15, 60, 6 * 60, 24 * 60].map((minutes) => minutes * MINUTE),
    lookMs: 2 * MINUTE,
  }),
});

/** When each TV and PC may be tried again, per account. */
export function handoverStorageKey(accountId: string): string {
  return `uniover.tv.handover.${encodeURIComponent(accountId)}`;
}

interface Wait {
  readonly fails: number;
  readonly until: number;
}
type Waits = Readonly<Record<string, Wait>>;

const pairOf = (tv: TvSummary, pc: AddPc) => `${tv.id} ${pc.slug}`;

/**
 * Starts by itself the delivery of the permission of this phone (ADR 0062), for each own Samsung TV that accepts the phone and
 * that no PC controls. Only the code is left to the person. It never takes a PC from another TV: that is for the sheet, which
 * asks. Only with the TV answering the phone, so the PC shows no code in vain.
 */
@Injectable({ providedIn: 'root' })
export class TvPcHandover {
  private readonly session = inject(SessionState);
  private readonly can = inject(TvAccess);
  private readonly phones = inject(PhoneTvs);
  private readonly selection = inject(TvSelection);
  private readonly api = inject(TvAddApi);
  private readonly access = inject(TvPhoneAccess);
  private readonly config = inject(TV_HANDOVER_CONFIG);
  private readonly document = inject(DOCUMENT);

  private readonly mine = computed(() =>
    this.config.enabled && this.can.view() && this.phones.givesPermission()
      ? (this.selection.tvs() ?? []).filter(
          (tv) =>
            tv.kind === 'samsung' &&
            tv.isOwner === true &&
            !tv.away &&
            (tv.appOnly === true || tv.permissionNeeded === true),
        )
      : [],
  );
  private readonly ready = computed(() =>
    this.mine().filter((tv) => {
      const status = this.phones.find(tv.id)?.status;
      return status?.needsPairing === false && status.reachable && status.power !== 'off';
    }),
  );
  /** Changes only when there is another TV to give, or another account. */
  private readonly about = computed(() =>
    [this.session.accountId(), ...this.ready().map((tv) => tv.id)].join(' '),
  );

  private open = false;
  private looking = false;
  /** TVs that stopped accepting this phone: once they accept it again, the permission is a new one. */
  private readonly refused = new Set<string>();

  /** Works while the caller lives (call it where `inject` works). */
  start(): void {
    this.open = true;
    const look = () => {
      if (this.document.visibilityState !== 'hidden') void this.look();
    };
    const timer = setInterval(look, this.config.lookMs);
    this.document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => {
      this.open = false;
      clearInterval(timer);
      this.document.removeEventListener('visibilitychange', look);
    });
    let account = this.session.accountId();
    effect(() => {
      const now = this.session.accountId();
      if (now !== account) untracked(() => this.access.release());
      account = now;
    });
    effect(() => {
      for (const tv of this.mine()) {
        const needs = this.phones.find(tv.id)?.status.needsPairing;
        if (needs) this.refused.add(tv.id);
        else if (needs === false && this.refused.delete(tv.id)) untracked(() => this.forget(tv));
      }
    });
    effect(() => {
      this.about();
      untracked(look);
    });
  }

  private async look(): Promise<void> {
    const account = this.session.accountId();
    if (this.looking || !account || this.ready().length === 0) return;
    this.looking = true;
    try {
      const pcs = await this.api.reachablePcs().catch((): AddPc[] => []);
      for (const tv of this.ready()) await this.give(account, tv, pcs);
    } finally {
      this.looking = false;
    }
  }

  /** One PC after the other, until one has the permission or showed its code. */
  private async give(account: string, tv: TvSummary, pcs: readonly AddPc[]): Promise<void> {
    for (const pc of pcs) {
      if (!this.open || account !== this.session.accountId()) return;
      if (!this.ready().some(({ id }) => id === tv.id)) return;
      if (!fits(tv, pc) || (this.read(account)[pairOf(tv, pc)]?.until ?? 0) > Date.now()) continue;
      const end = await this.access.startAlone(tv, pc);
      // The person is giving a permission right now.
      if (end === undefined) return;
      if (account !== this.session.accountId()) return;
      this.note(account, pairOf(tv, pc), worked(end));
      if (worked(end) || !end?.startsWith('begin:')) return;
    }
  }

  private note(account: string, pair: string, done: boolean): void {
    const all = this.read(account);
    const fails = done ? 0 : (all[pair]?.fails ?? 0) + 1;
    const { waitsMs } = this.config;
    // One that worked waits as well: the list may take a while to say that the PC controls the TV.
    const wait = waitsMs[Math.min(Math.max(fails, 1), waitsMs.length) - 1] ?? 0;
    this.write(account, { ...all, [pair]: { fails, until: Date.now() + wait } });
  }

  private forget(tv: TvSummary): void {
    const account = this.session.accountId();
    if (!account) return;
    const kept = Object.entries(this.read(account)).filter(
      ([pair]) => !pair.startsWith(`${tv.id} `),
    );
    this.write(account, Object.fromEntries(kept));
  }

  private read(account: string): Waits {
    try {
      const raw = this.document.defaultView?.localStorage.getItem(handoverStorageKey(account));
      const all: unknown = JSON.parse(raw ?? '{}');
      if (!all || typeof all !== 'object') return {};
      return Object.fromEntries(
        Object.entries(all as Record<string, Partial<Wait> | null>).filter(
          ([, wait]) => Number.isFinite(wait?.fails) && Number.isFinite(wait?.until),
        ),
      ) as Waits;
    } catch {
      return {};
    }
  }

  private write(account: string, waits: Waits): void {
    try {
      const all = JSON.stringify(waits);
      this.document.defaultView?.localStorage.setItem(handoverStorageKey(account), all);
    } catch {
      // no storage: the PC itself limits how often it shows a code
    }
  }
}

/** The PC of the TV or, for a TV without one, a PC that is not on another TV. */
function fits(tv: TvSummary, pc: AddPc): boolean {
  if (!pc.online || !pc.takesPermission || pc.shared) return false;
  return tv.agentSlug ? pc.slug === tv.agentSlug : !pc.tvId || pc.tvId === tv.id;
}
