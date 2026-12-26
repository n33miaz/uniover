import { DOCUMENT, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { readUniOverTv } from '../native/native-plugins';
import { NativeShell } from '../native/native-shell';
import { parseShellRelease } from '../native/shell-update/shell-update.service';
import { APP_IDENTITIES } from './app-identity';
import { AppIdentityNotice } from './app-identity-notice';
import { APP_NAME, APP_REVISION, revisionOf } from './app-revision';
import { isAndroid, isIos, readInstallEnv } from './install-env';

/** The last build (`versionCode`) of the Android app that was published with the old name. */
export const LAST_OLD_NAME_BUILD = 17_806_144;
const ANSWER_LIMIT_MS = 8_000;

export type OutdatedLock =
  /** The web app installed by the browser: it is removed and another one takes its place. */
  | { readonly kind: 'android' | 'ios' | 'computer' }
  /** The Android app, updated in place. `url` is `null` in one that cannot hand a download to the browser. */
  | { readonly kind: 'app'; readonly url: string | null };

interface SiteConfig {
  readonly outdatedLock?: unknown;
  readonly outdatedLockIos?: unknown;
}

/**
 * Decides whether the installed app is an old one that has to be replaced (ADR 0052). It takes proof: the revision of the
 * `start_url` for the web app, the build for the Android app. Without proof, offline, with the switch off (`outdatedLock` in
 * `app-shell.json`) or while the site does not serve the new versions, nothing shows. An iPhone or iPad keeps the app it has
 * unless `outdatedLockIos` is `true`: removing it there takes the sign-in with it.
 */
@Injectable({ providedIn: 'root' })
export class OutdatedInstall {
  private readonly doc = inject(DOCUMENT);
  private readonly win = this.doc.defaultView;
  private readonly native = inject(NativeShell).isNativeShell;
  private readonly identity = inject(AppIdentityNotice);
  private readonly destroyRef = inject(DestroyRef);
  private readonly lock = signal<OutdatedLock | null>(null);
  private run = 0;

  readonly shown = this.lock.asReadonly();

  /** Resolves with the first decision made. */
  async start(): Promise<void> {
    const win = this.win;
    if (!win) return;
    const again = () => void this.check(win);
    const onVisibility = () => {
      if (this.doc.visibilityState === 'visible') again();
    };
    win.addEventListener('online', again);
    win.addEventListener('offline', again);
    this.doc.addEventListener('visibilitychange', onVisibility);
    this.destroyRef.onDestroy(() => {
      win.removeEventListener('online', again);
      win.removeEventListener('offline', again);
      this.doc.removeEventListener('visibilitychange', onVisibility);
    });
    await this.check(win);
  }

  private async check(win: Window): Promise<void> {
    const run = ++this.run;
    if (!win.navigator.onLine) return this.set(null);
    const lock = await this.decide(win).catch(() => null);
    if (run === this.run) this.set(lock);
  }

  private set(lock: OutdatedLock | null): void {
    this.lock.set(lock);
    this.identity.locked.set(lock !== null);
  }

  private async decide(win: Window): Promise<OutdatedLock | null> {
    if (this.native) {
      const info = await inTime(readUniOverTv(win)?.info());
      // An app that answers without its build is from before the build was told.
      if (!info || (info.build ?? 0) > LAST_OLD_NAME_BUILD) return null;
      const config = await this.siteIsNew();
      const release = config && parseShellRelease(config);
      return release ? { kind: 'app', url: info.build === undefined ? null : release.url } : null;
    }
    const config = this.identity.outdatedApp && (await this.siteIsNew());
    if (!config) return null;
    const env = readInstallEnv(win);
    if (isIos(env)) return config.outdatedLockIos === true ? { kind: 'ios' } : null;
    return { kind: isAndroid(env) ? 'android' : 'computer' };
  }

  /** The configuration of the site, once it says that the switch is on and both new versions are there to install. */
  private async siteIsNew(): Promise<SiteConfig | null> {
    const [config, offer, manifest] = (await Promise.all([
      fresh('/app-shell.json'),
      fresh('/instalar/app.json'),
      fresh(APP_IDENTITIES[this.identity.outdatedApp ?? 'root'].manifest),
    ])) as [SiteConfig, { android?: { build?: number } }, { name?: string; start_url?: string }];
    const revision = revisionOf(new URL(manifest.start_url ?? '', this.doc.baseURI).href);
    const isNew =
      config.outdatedLock !== false &&
      (offer.android?.build ?? 0) > LAST_OLD_NAME_BUILD &&
      manifest.name === APP_NAME &&
      revision !== null &&
      revision >= APP_REVISION;
    return isNew ? config : null;
  }
}

/** The answer of the app, or a failure at the same limit of the site: the notices wait for this decision. */
async function inTime<T>(answer: T | Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer')), ANSWER_LIMIT_MS);
  });
  return Promise.race([answer, limit]).finally(() => clearTimeout(timer));
}

/** A file from the site itself: with the query, the copy that the service worker keeps does not answer. */
async function fresh(path: string): Promise<unknown> {
  const response = await fetch(`${path}?fresh`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}
