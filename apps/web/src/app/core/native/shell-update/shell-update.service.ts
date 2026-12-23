import { DOCUMENT, DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { NativeShell } from '../native-shell';

// The query keeps the service worker's precached copy from answering: the file has to come from the site.
const RELEASE_FILE = '/app-shell.json?fresh';
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const DISMISSED_KEY = 'uniover.app-shell.dismissed';
const VERSION = /^\d+\.\d+\.\d+$/;

export interface ShellRelease {
  latest: string;
  minimum: string;
  url: string;
}

/** Numeric comparison of two `x.y.z` versions: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** The Android entry of `app-shell.json`, or `null` when the file is not what was expected. */
export function parseShellRelease(body: unknown): ShellRelease | null {
  const android = (body as { android?: Partial<Record<keyof ShellRelease, unknown>> } | null)
    ?.android;
  const { latest, minimum, url } = android ?? {};
  if (typeof latest !== 'string' || !VERSION.test(latest)) return null;
  if (typeof minimum !== 'string' || !VERSION.test(minimum)) return null;
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  return { latest, minimum, url };
}

/**
 * Tells whether the installed Android app is older than the published one. The site updates itself inside the app; the
 * APK does not, and a person who installed it outside a store has no other way to hear about a new one.
 */
@Injectable({ providedIn: 'root' })
export class ShellUpdate {
  private readonly version = inject(NativeShell).shellVersion;
  private readonly doc = inject(DOCUMENT);
  private readonly release = signal<ShellRelease | null>(null);
  private readonly dismissed = signal(this.readDismissed());
  private checkedAt = -Infinity;

  /** What to tell the person, or `null`. A required update cannot be dismissed. */
  readonly notice = computed(() => {
    const release = this.release();
    if (!release || this.version === null) return null;
    const required = compareVersions(this.version, release.minimum) < 0;
    if (!required) {
      if (compareVersions(this.version, release.latest) >= 0) return null;
      if (this.dismissed() === release.latest) return null;
    }
    return { url: release.url, required };
  });

  constructor() {
    if (this.version === null) return;
    const onVisibility = () => {
      if (this.doc.visibilityState === 'visible') void this.check();
    };
    this.doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() =>
      this.doc.removeEventListener('visibilitychange', onVisibility),
    );
    void this.check();
  }

  dismiss(): void {
    const latest = this.release()?.latest ?? null;
    this.dismissed.set(latest);
    try {
      if (latest) this.doc.defaultView?.sessionStorage.setItem(DISMISSED_KEY, latest);
    } catch {
      // Without storage the choice lasts until the page reloads.
    }
  }

  private async check(): Promise<void> {
    if (Date.now() - this.checkedAt < CHECK_INTERVAL_MS) return;
    this.checkedAt = Date.now();
    try {
      const response = await fetch(RELEASE_FILE, { cache: 'no-store' });
      if (response.ok) this.release.set(parseShellRelease(await response.json()));
    } catch {
      // Offline or not JSON: what was already known stays.
    }
  }

  private readDismissed(): string | null {
    try {
      return this.doc.defaultView?.sessionStorage.getItem(DISMISSED_KEY) ?? null;
    } catch {
      return null;
    }
  }
}
