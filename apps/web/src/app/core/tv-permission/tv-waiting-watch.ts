import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  Injector,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { userCan } from '../session/access';
import { SessionState } from '../session/session-state';
import { PermissionAsk, TvPermissionService } from './tv-permission.service';
import { PromptLeaseHandle, TvPromptLease } from './tv-prompt-lease';
import { TvWaitingRequests, WaitingRequest } from './tv-waiting-requests';

/** How often a waiting request is tried again while the app is on the screen. */
export const WAITING_WATCH_MS = new InjectionToken<number>('WAITING_WATCH_MS', {
  providedIn: 'root',
  factory: () => 30_000,
});

/** What the API asks of who requests the accept of a TV. */
const TV_CONTROL_PERMISSION = 'tv:control';

/** The question is on the TV. */
const ON_THE_TV: ReadonlySet<PermissionAsk> = new Set(['asked', 'busy']);
/** The TV certainly got nothing. Any other answer leaves a doubt, and the next try waits longer. */
const NOTHING_ASKED: ReadonlySet<PermissionAsk> = new Set([
  'unreachable',
  'standby',
  'noscreen',
  'offline',
]);

/** A kept request that reached its TV, with the lease that holds the question there. */
export interface DeliveredRequest {
  readonly tvId: string;
  readonly name: string;
  readonly lease: PromptLeaseHandle;
  readonly stillNeeded: () => Promise<boolean>;
}

/**
 * Delivers the requests that wait for their TV, by its PC. While the app is on the screen it tries at once on opening and on
 * coming back, and then from time to time. There is no probe before the request: the PC only looks whether the TV answers, and
 * nothing appears on one that is off. The PC refuses a TV that is not the one of the request.
 */
@Injectable({ providedIn: 'root' })
export class TvWaitingWatch {
  private readonly requests = inject(TvWaitingRequests);
  private readonly permission = inject(TvPermissionService);
  private readonly leases = inject(TvPromptLease);
  private readonly session = inject(SessionState);
  private readonly doc = inject(DOCUMENT);
  private readonly everyMs = inject(WAITING_WATCH_MS);
  private readonly visible = signal(false);
  private running = false;

  private readonly mayAsk = computed(
    () =>
      this.session.isAuthenticated() &&
      this.session.accountId() !== null &&
      userCan(this.session.user(), TV_CONTROL_PERMISSION),
  );

  /** The request that just reached its TV, until its sheet closes. It never passes to another account. */
  readonly delivered = linkedSignal<string | null, DeliveredRequest | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });

  /** Watches while the caller lives. */
  start(injector: Injector): void {
    const seen = () => this.visible.set(this.doc.visibilityState !== 'hidden');
    seen();
    this.doc.addEventListener('visibilitychange', seen);
    injector
      .get(DestroyRef)
      .onDestroy(() => this.doc.removeEventListener('visibilitychange', seen));
    const on = computed(() => this.visible() && this.mayAsk());
    const waits = computed(() => on() && this.requests.all().some(byPc));
    effect(
      () => {
        this.session.accountId();
        if (on()) untracked(() => void this.turn());
      },
      { injector },
    );
    effect(
      (onCleanup) => {
        if (!waits()) return;
        const timer = setInterval(() => void this.turn(), this.everyMs);
        onCleanup(() => clearInterval(timer));
      },
      { injector },
    );
  }

  /** One look at every waiting request. It stops at the first that reaches its TV: one question at a time. */
  async turn(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const request of this.requests.reread().filter(byPc)) {
        if (this.onAnotherSheet(request.tvId)) continue;
        if (await this.deliver(request)) return;
      }
    } finally {
      this.running = false;
    }
  }

  /** A sheet follows a request now, or asks the person about another TV: this one waits for its turn. */
  private onAnotherSheet(tvId: string): boolean {
    const open = this.permission.current();
    return (
      this.delivered() !== null ||
      this.permission.following() ||
      (open !== null && open.tvId !== tvId)
    );
  }

  private async deliver({ tvId, name }: WaitingRequest): Promise<boolean> {
    const account = this.session.accountId();
    if (!this.requests.take(tvId)) return false;
    const stillNeeded = this.permission.acceptReader(tvId);
    const needed = await stillNeeded();
    if (account !== this.session.accountId()) return false;
    if (!needed) {
      this.requests.end(tvId);
      this.permission.accepted.set(tvId);
      return false;
    }
    const lease = await this.leases.hold(tvId);
    const outcome = lease.lost() ? 'noscreen' : await this.permission.ask(tvId);
    if (account !== this.session.accountId()) {
      lease.release();
      return false;
    }
    // With the lease lost on the way the PC takes the question off the TV: the request goes on waiting.
    if (ON_THE_TV.has(outcome) && !lease.lost()) {
      this.requests.end(tvId);
      this.delivered.set({ tvId, name, lease, stillNeeded });
      return true;
    }
    lease.release();
    if (NOTHING_ASKED.has(outcome)) this.requests.giveBack(tvId);
    else if (outcome === 'gone') this.requests.end(tvId);
    return false;
  }
}

/** The phone delivers the ones of its own pairings. */
export function byPc(request: WaitingRequest): boolean {
  return request.nativeId === undefined;
}
