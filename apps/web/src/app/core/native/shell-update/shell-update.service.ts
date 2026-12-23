import { DOCUMENT, DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { NativeShell } from '../native-shell';

// The query keeps the service worker's precached copy from answering: the file has to come from the site.
const RELEASE_FILE = '/app-shell.json?fresh';
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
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
 * Tells whether the installed Android app is too old to work with the site. The site updates itself inside the app, so an
 * older app that still works says nothing; below the published minimum only a new download helps.
 */
@Injectable({ providedIn: 'root' })
export class ShellUpdate {
  private readonly version = inject(NativeShell).shellVersion;
  private readonly doc = inject(DOCUMENT);
  private readonly release = signal<ShellRelease | null>(null);
  private checkedAt = -Infinity;

  /** Where to download the new app when this one is below the minimum, or `null`. */
  readonly notice = computed(() => {
    const release = this.release();
    if (!release || this.version === null) return null;
    return compareVersions(this.version, release.minimum) < 0 ? { url: release.url } : null;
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
}
