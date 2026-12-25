import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, InjectionToken, inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { canUseModule } from '../auth/guest-home';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { ModulePrefs } from '../modules/module-prefs';
import { ModuleRegistry } from '../modules/module-registry';
import { SessionState } from '../session/session-state';
import { MODULE_CHUNKS, addressParts, chunksOf, loadTogether } from './module-chunks';
import { PendingRequests } from './pending-requests';

export interface ModulePreloadConfig {
  /** The kinds of connection (`navigator.connection.effectiveType`) on which nothing is loaded ahead of a touch. */
  readonly slowConnections: readonly string[];
  /** The pause that stands for idle time in a browser without `requestIdleCallback`. */
  readonly idleFallbackMs: number;
}

export const MODULE_PRELOAD_CONFIG = new InjectionToken<ModulePreloadConfig>(
  'MODULE_PRELOAD_CONFIG',
  {
    providedIn: 'root',
    factory: () => ({ slowConnections: ['slow-2g', '2g', '3g'], idleFallbackMs: 300 }),
  },
);

/** The code of each area; a test puts its own in place. */
export const PRELOAD_CHUNKS = new InjectionToken('PRELOAD_CHUNKS', {
  providedIn: 'root',
  factory: () => MODULE_CHUNKS,
});

interface Connection {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}

/** The areas this account opened on this device, the last one first. The account in the key lets "Sair" erase it. */
const RECENT_PREFIX = 'uniover.modules.recent.v1.';
const HOME = '/';
const SETTINGS = '/ajustes';

/**
 * Has the code of an area here before the person opens it:
 * - in the idle time after the first screen has its answers, the areas this account can open, one at a time, the last used
 *   first. Never with data saving on, on a slow network or without the server;
 * - when the finger touches a link, without waiting for it to leave.
 */
@Injectable({ providedIn: 'root' })
export class ModulePreload {
  private readonly chunks = inject(PRELOAD_CHUNKS);
  private readonly config = inject(MODULE_PRELOAD_CONFIG);
  private readonly pending = inject(PendingRequests);
  private readonly session = inject(SessionState);
  private readonly connectivity = inject(ConnectivityService);
  private readonly prefs = inject(ModulePrefs);
  private readonly registry = inject(ModuleRegistry);
  private readonly router = inject(Router);
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly done = new Set<string>();
  private running = false;

  /** Follows the screens for as long as the owner of `destroyRef` (the app shell) lives, and the touches inside `host`. */
  follow(host: HTMLElement, destroyRef: DestroyRef): void {
    const touched = (event: Event) => this.touch(event.target);
    host.addEventListener('pointerdown', touched, { passive: true });
    const screens = this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd))
      .subscribe((event) => this.opened(event.urlAfterRedirects));
    destroyRef.onDestroy(() => {
      host.removeEventListener('pointerdown', touched);
      screens.unsubscribe();
    });
  }

  private opened(address: string): void {
    this.remember(address);
    void this.loadAhead();
  }

  private touch(target: EventTarget | null): void {
    const href = target instanceof Element && target.closest('a[href]')?.getAttribute('href');
    if (!href || !href.startsWith('/') || this.connection()?.saveData) return;
    void loadTogether(chunksOf(href, this.chunks));
  }

  private async loadAhead(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.quiet();
      for (let next = this.next(); next !== undefined; next = this.next()) {
        // It did not come (no network, a new version on the server): the next screen opened tries again.
        if (!(await loadTogether(chunksOf(next, this.chunks)))) return;
        this.done.add(next);
        await this.quiet();
      }
    } finally {
      this.running = false;
    }
  }

  /** The next area to load, or `undefined` when there is none or this is no moment to load anything. */
  private next(): string | undefined {
    if (!this.session.isAuthenticated() || this.connectivity.serverState() !== 'ok') return;
    if (!this.networkAllows()) return;
    const role = this.session.role();
    const permissions = this.session.knownPermissions();
    const open = this.prefs.visible().flatMap(({ definition }) => {
      const path = this.registry.path(definition);
      return path !== null && canUseModule(role, permissions, definition.id) ? [path] : [];
    });
    const recent = this.recent().filter((path) => open.includes(path));
    // Início comes first: it is the way out of a module opened by its address.
    return [HOME, ...recent, ...open, SETTINGS].find((path) => !this.done.has(path));
  }

  /** Without `navigator.connection` nothing says how the network is: only what the service worker keeps here is loaded. */
  private networkAllows(): boolean {
    const connection = this.connection();
    if (!connection) return Boolean(this.win?.navigator.serviceWorker?.controller);
    const slow = this.config.slowConnections.includes(connection.effectiveType ?? '');
    return !slow && connection.saveData !== true;
  }

  private connection(): Connection | undefined {
    return (this.win?.navigator as { connection?: Connection } | undefined)?.connection;
  }

  /** Idle time with every request answered. */
  private async quiet(): Promise<void> {
    do {
      await this.pending.settled();
      await this.idle();
    } while (this.pending.any);
  }

  private idle(): Promise<void> {
    return new Promise((resolve) => {
      const win = this.win;
      if (typeof win?.requestIdleCallback === 'function') win.requestIdleCallback(() => resolve());
      else setTimeout(resolve, this.config.idleFallbackMs);
    });
  }

  private remember(address: string): void {
    const [area] = addressParts(address);
    const account = this.session.accountId();
    if (area === undefined || account === null || !Object.hasOwn(this.chunks, area)) return;
    const path = `/${area}`;
    const recent = [path, ...this.recent().filter((other) => other !== path)];
    try {
      this.win?.localStorage.setItem(RECENT_PREFIX + account, JSON.stringify(recent));
    } catch {
      // No storage: the order of Início is used.
    }
  }

  private recent(): readonly string[] {
    try {
      const raw = this.win?.localStorage.getItem(RECENT_PREFIX + this.session.accountId());
      const saved: unknown = JSON.parse(raw ?? '[]');
      return Array.isArray(saved) ? saved.filter((path) => typeof path === 'string') : [];
    } catch {
      return [];
    }
  }
}
