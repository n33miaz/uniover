import { DOCUMENT, Injectable, InjectionToken, inject, signal } from '@angular/core';
import {
  APP_HANDOVER_CONFIG,
  HandoverEnv,
  canHandOver,
  handoverIntent,
  isWaiting,
  screenIntent,
} from './app-handover.rules';

/** One entry of `navigator.getInstalledRelatedApps()`. */
export interface InstalledApp {
  readonly platform: string;
  readonly id?: string;
}

/** The browser, and its list of installed apps where it has one; the tests replace it. */
export const APP_HANDOVER_ENV = new InjectionToken<
  HandoverEnv & { readonly installedApps?: () => Promise<readonly InstalledApp[]> }
>('APP_HANDOVER_ENV', {
  providedIn: 'root',
  factory: () => {
    const win = inject(DOCUMENT).defaultView;
    const nav = win?.navigator as
      | (Navigator & { getInstalledRelatedApps?: () => Promise<readonly InstalledApp[]> })
      | undefined;
    return {
      userAgent: nav?.userAgent ?? '',
      topLevel: win !== null && win.top === win,
      automated: nav?.webdriver === true,
      installedApps: nav?.getInstalledRelatedApps?.bind(nav),
    };
  },
});

/** Leaves for the `intent:` address; the tests replace it (jsdom does not navigate). */
export const APP_HANDOVER_NAVIGATE = new InjectionToken<(url: string) => void>(
  'APP_HANDOVER_NAVIGATE',
  {
    providedIn: 'root',
    factory: () => {
      const win = inject(DOCUMENT).defaultView;
      return (url) => win?.location.assign(url);
    },
  },
);

/** Since when this browser is known to have no app. */
const ABSENT_KEY = 'uniover.app-handover.absent-since';
/** The person prefers the browser on this device. */
const STAY_KEY = 'uniover.app-handover.stay';

/**
 * Continues in the installed app what was open in the browser. A page cannot open an app by itself, so the first tap on a
 * control does it (`AppHandoverTap`), once per page. Where there is no app the browser comes back with a mark and is left
 * alone for `waitMs`, unless it says meanwhile that the app is installed.
 */
@Injectable({ providedIn: 'root' })
export class AppHandover {
  private readonly config = inject(APP_HANDOVER_CONFIG);
  private readonly env = inject(APP_HANDOVER_ENV);
  private readonly navigate = inject(APP_HANDOVER_NAVIGATE);
  private readonly win = inject(DOCUMENT).defaultView;

  /** This browser can open the app. */
  readonly supported = canHandOver(this.env);
  /** The query parameter that `cameBack` answers to. */
  readonly mark = this.config.mark;
  private readonly stay = signal(this.read(STAY_KEY) !== null);
  /** The person chose to stay in the browser. */
  readonly staying = this.stay.asReadonly();
  /** This page already tried: whatever came of it, the next taps are for the controls. */
  private tried = false;

  constructor() {
    if (this.supported) void this.detect();
  }

  /** The next tap on a control opens the app. */
  ready(): boolean {
    return this.supported && !this.tried && !this.stay() && !this.waiting() && !!this.intent();
  }

  open(): void {
    const intent = this.supported ? this.intent() : null;
    if (!intent) return;
    this.tried = true;
    this.navigate(intent);
  }

  /**
   * A button that says it opens the app: the screen `path` there or, without the app, the screen `back` here, with the mark.
   * It is a request of the person, so the wait and the choice of the browser do not hold it.
   */
  openScreen(path: string, back: string): void {
    const origin = this.win?.location.origin;
    const intent = this.supported && origin ? screenIntent(path, back, origin, this.config) : null;
    if (intent) this.navigate(intent);
  }

  /** The page opened with the mark: there was no app to open. */
  cameBack(): void {
    this.tried = true;
    this.write(ABSENT_KEY, String(Date.now()));
  }

  stayInBrowser(): void {
    this.stay.set(true);
    this.write(STAY_KEY, '1');
  }

  /** The opposite choice. It is a tap too, so it already opens the app. */
  useApp(): void {
    this.stay.set(false);
    this.write(STAY_KEY, null);
    this.write(ABSENT_KEY, null);
    this.open();
  }

  private async detect(): Promise<void> {
    try {
      const apps = (await this.env.installedApps?.()) ?? [];
      if (apps.some((app) => app.platform === 'play' && app.id === this.config.package)) {
        this.write(ABSENT_KEY, null);
      }
    } catch {
      // The browser did not say: the first tap finds out.
    }
  }

  private intent(): string | null {
    const location = this.win?.location;
    return location ? handoverIntent(location.href, location.origin, this.config) : null;
  }

  private waiting(): boolean {
    const since = this.read(ABSENT_KEY);
    return isWaiting(since === null ? null : Number(since), Date.now(), this.config.waitMs);
  }

  private read(key: string): string | null {
    try {
      return this.win?.localStorage.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string | null): void {
    try {
      if (value === null) this.win?.localStorage.removeItem(key);
      else this.win?.localStorage.setItem(key, value);
    } catch {
      // Storage full or blocked: it is valid for this visit.
    }
  }
}
