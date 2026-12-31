import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { type UniOverTvPlugin, readUniOverTv } from '../native/native-plugins';
import { SessionState } from '../session/session-state';
import type { PhoneTvAnswer } from './device-reach';

/** Where the TV screen keeps, per account, the TVs paired on this phone and the end of each shared one. */
const LINKS_KEY = 'uniover.tv.phone';
/** The longest wait a timer takes; a later end is waited for in steps. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The TVs this account paired on this phone, and whether the app is connected to each one now. It only listens: opening a
 * connection may put a request on the screen of the TV, so that stays with the TV screen. Without a connection nobody tried,
 * or the app let go of it, which says nothing about the TV.
 */
@Injectable({ providedIn: 'root' })
export class PhoneTvReach {
  private readonly session = inject(SessionState);
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly connected = signal<ReadonlySet<string>>(new Set());
  private readonly reads = signal(0);
  private listening = false;

  /** The TVs that count now, and when the next shared one of them ends. */
  private readonly current = computed(() => {
    this.reads();
    const connected = this.connected();
    const account = this.session.accountId();
    let nextEnd = Infinity;
    if (!account || !this.plugin()) return { tvs: [], nextEnd };
    const ends = this.stored(`${LINKS_KEY}.until.${encodeURIComponent(account)}`);
    const links = Object.entries(this.stored(`${LINKS_KEY}.${encodeURIComponent(account)}`));
    const tvs = links.flatMap(([nativeId, tvId]): PhoneTvAnswer[] => {
      if (tvId !== null && typeof tvId !== 'string') return [];
      const end = tvId === null ? undefined : ends[tvId];
      if (typeof end === 'number') {
        if (Date.now() >= end) return [];
        nextEnd = Math.min(nextEnd, end);
      }
      return [{ tvId, answers: connected.has(nativeId) ? true : null }];
    });
    return { tvs, nextEnd };
  });

  readonly tvs = computed<readonly PhoneTvAnswer[]>(() => this.current().tvs);

  constructor() {
    // Time passing changes no signal: a timer reads again when the next shared TV ends.
    effect((onCleanup) => {
      const { nextEnd } = this.current();
      if (nextEnd === Infinity) return;
      const wait = Math.min(nextEnd - Date.now(), MAX_TIMER_MS);
      const timer = setTimeout(() => this.reads.update((count) => count + 1), wait);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Asks the app which TVs it is connected to; from then on it tells every change. Nothing is asked to a TV. */
  async read(): Promise<void> {
    this.reads.update((count) => count + 1);
    const plugin = this.plugin();
    if (!plugin) return;
    try {
      if (!this.listening) {
        this.listening = true;
        plugin.addListener('tvState', ({ id, reachable }) => this.put(id, reachable));
      }
      const { tvs } = await plugin.list();
      this.connected.set(new Set(tvs.filter((tv) => tv.reachable).map((tv) => tv.id)));
    } catch {
      // An app that refuses this page tells nothing about its TVs.
    }
  }

  private put(nativeId: string, reachable: boolean): void {
    if (this.connected().has(nativeId) === reachable) return;
    const others = [...this.connected()].filter((id) => id !== nativeId);
    this.connected.set(new Set(reachable ? [...others, nativeId] : others));
  }

  private plugin(): UniOverTvPlugin | null {
    return this.win && readUniOverTv(this.win);
  }

  private stored(key: string): Readonly<Record<string, unknown>> {
    try {
      const value: unknown = JSON.parse(this.win?.localStorage.getItem(key) ?? 'null');
      return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
}
