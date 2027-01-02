import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject, linkedSignal, signal } from '@angular/core';
import { SessionState } from '../session/session-state';

const KEY = 'uniover.tv.waiting';

/** How long a request waits for a TV that did not answer. */
export const WAITING_REQUEST_MS = new InjectionToken<number>('WAITING_REQUEST_MS', {
  providedIn: 'root',
  factory: () => 24 * 60 * 60 * 1000,
});

/** After a request that may have reached the TV, how long until it may ask again: longer than the question stays on it. */
export const WAITING_GAP_MS = 5 * 60 * 1000;

/** A request the TV has not received yet. */
export interface WaitingRequest {
  /** The TV of the account. */
  readonly tvId: string;
  /** The pairing of this phone that the request renews: the identity of the TV. Absent when a PC asks. */
  readonly nativeId?: string;
  /** The name the person gave to the TV when the request was made. */
  readonly name: string;
  /** The instant it ends, in milliseconds. */
  readonly until: number;
  /** Nothing is asked before this instant. */
  readonly notBefore?: number;
}

function isRequest(value: unknown): value is WaitingRequest {
  if (!value || typeof value !== 'object') return false;
  const { tvId, nativeId, name, until, notBefore } = value as Record<string, unknown>;
  return (
    typeof tvId === 'string' &&
    tvId !== '' &&
    typeof name === 'string' &&
    Number.isFinite(until) &&
    (nativeId === undefined || typeof nativeId === 'string') &&
    (notBefore === undefined || Number.isFinite(notBefore))
  );
}

/**
 * The requests for acceptance that wait for their TV, per account and only on this device: one for each TV. They outlive the
 * page. An ended one stays until the person sees that it ended.
 */
@Injectable({ providedIn: 'root' })
export class TvWaitingRequests {
  private readonly session = inject(SessionState);
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly lifeMs = inject(WAITING_REQUEST_MS);

  private readonly kept = linkedSignal<string | null, readonly WaitingRequest[]>({
    source: () => this.session.accountId(),
    computation: (account) => this.read(account),
  });
  readonly all = this.kept.asReadonly();
  /** The instant of the last reading: what ended is told by it. */
  private readonly now = signal(Date.now());

  /** Keeps the request. One that already waits for this TV goes on, with the end it had. */
  keep(request: Pick<WaitingRequest, 'tvId' | 'nativeId' | 'name'>): void {
    const before = this.reread().find((item) => item.tvId === request.tvId);
    const waits = before !== undefined && before.until > Date.now();
    this.put(request.tvId, {
      ...(waits ? before : {}),
      ...request,
      until: waits ? before.until : Date.now() + this.lifeMs,
    });
  }

  /** The person gave it up or saw that it ended, or the TV received it. */
  end(tvId: string): void {
    this.reread();
    this.put(tvId, null);
  }

  /**
   * Takes the turn to ask the TV, in this page and in the others of the device. `false`: the request ended, or another turn may
   * still have its question on the TV.
   */
  take(tvId: string): boolean {
    const now = Date.now();
    const request = this.reread().find((item) => item.tvId === tvId);
    if (!request || request.until <= now || (request.notBefore ?? 0) > now) return false;
    this.put(tvId, { ...request, notBefore: now + WAITING_GAP_MS });
    return true;
  }

  /** The TV certainly got nothing in that turn: it may be tried again at once. */
  giveBack(tvId: string): void {
    const request = this.reread().find((item) => item.tvId === tvId);
    if (request) this.put(tvId, { ...request, notBefore: undefined });
  }

  of(tvId: string): WaitingRequest | undefined {
    return this.kept().find((item) => item.tvId === tvId);
  }

  /** The time of the request is over, and the TV never received it. */
  isOver(request: WaitingRequest): boolean {
    return request.until <= this.now();
  }

  /** Another page of this device may have changed them. */
  reread(): readonly WaitingRequest[] {
    const stored = this.read(this.session.accountId(), this.kept());
    this.kept.set(stored);
    this.now.set(Date.now());
    return stored;
  }

  private put(tvId: string, request: WaitingRequest | null): void {
    const others = this.kept().filter((item) => item.tvId !== tvId);
    const next = request ? [...others, request] : others;
    this.kept.set(next);
    const account = this.session.accountId();
    if (!account) return;
    try {
      this.win?.localStorage.setItem(this.key(account), JSON.stringify(next));
    } catch {
      // No storage: the requests last while the page is open.
    }
  }

  private read(
    account: string | null,
    without: readonly WaitingRequest[] = [],
  ): readonly WaitingRequest[] {
    if (!account) return [];
    try {
      const text = this.win?.localStorage.getItem(this.key(account));
      if (!text) return without;
      const stored: unknown = JSON.parse(text);
      return Array.isArray(stored) ? stored.filter(isRequest) : [];
    } catch {
      return without;
    }
  }

  private key(account: string): string {
    return `${KEY}.${encodeURIComponent(account)}`;
  }
}
