import { InjectionToken } from '@angular/core';
import { ANDROID_WEB_VIEW, isAndroid } from '../../pwa/install-env';
import { readNativeShell } from '../native-shell';

/** What the hand over to the installed app uses; each value is a parameter with a default. */
export interface AppHandoverConfig {
  /** The app that opens the address. */
  readonly package: string;
  /** The query parameter of the address the browser comes back to when it has no app to open. */
  readonly mark: string;
  /** How long a browser that came back is left alone. */
  readonly waitMs: number;
  /** The screens that are handed over; every other address stays in the browser. */
  readonly paths: readonly string[];
}

export const APP_HANDOVER_DEFAULTS: AppHandoverConfig = {
  package: 'br.uniover.app',
  mark: 'sem-app',
  waitMs: 7 * 24 * 60 * 60 * 1000,
  paths: ['/tv', '/tv/'],
};

export const APP_HANDOVER_CONFIG = new InjectionToken<AppHandoverConfig>('APP_HANDOVER_CONFIG', {
  providedIn: 'root',
  factory: () => APP_HANDOVER_DEFAULTS,
});

/** What the browser says about itself. */
export interface HandoverEnv {
  readonly userAgent: string;
  readonly topLevel: boolean;
  /** `navigator.webdriver`: a browser run by a program has no person and no installed app to continue in. */
  readonly automated: boolean;
}

/** Chromium and the browsers made from it; the web view of another app does not open `intent:` addresses. */
const CHROMIUM = /\bChrome\/\d/;

/** A Chromium browser on Android, in a page of its own, outside the app. */
export function canHandOver(env: HandoverEnv): boolean {
  return (
    env.topLevel &&
    !env.automated &&
    isAndroid(env) &&
    CHROMIUM.test(env.userAgent) &&
    !ANDROID_WEB_VIEW.test(env.userAgent) &&
    readNativeShell(env.userAgent) === null
  );
}

/** Names of query parameters that carry a credential: their address never leaves the browser. */
const CREDENTIAL = /token|cod(e|igo)|secret|segredo|senha|password/i;

/**
 * The `intent:` address that opens `address` in the app, or `null` when it is not a screen of the site that is handed over.
 * Without the app the browser goes to the same address with the mark.
 */
export function handoverIntent(
  address: string,
  origin: string,
  config: AppHandoverConfig = APP_HANDOVER_DEFAULTS,
): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.origin !== origin || !config.paths.includes(url.pathname)) return null;
  if ([...url.searchParams.keys()].some((name) => CREDENTIAL.test(name))) return null;
  url.hash = '';
  // Only touched when it is there: writing the parameters encodes the whole query again.
  if (url.searchParams.has(config.mark)) url.searchParams.delete(config.mark);
  return intentTo(url, new URL(url), config);
}

/** A screen of the site by its path alone: letters, bars and hyphens, with no room for a query, a fragment or a secret. */
const SCREEN = /^\/(?:[a-z-]+\/)*[a-z-]*$/;

/**
 * The `intent:` address of a button that opens the screen `path` in the app. Without the app the browser goes to the screen
 * `back`, with the mark. `null` when either is more than the path of a screen.
 */
export function screenIntent(
  path: string,
  back: string,
  origin: string,
  config: AppHandoverConfig = APP_HANDOVER_DEFAULTS,
): string | null {
  if (!SCREEN.test(path) || !SCREEN.test(back)) return null;
  return intentTo(new URL(path, origin), new URL(back, origin), config);
}

function intentTo(target: URL, back: URL, config: AppHandoverConfig): string {
  back.searchParams.set(config.mark, '1');
  return (
    `intent://${target.host}${target.pathname}${target.search}#Intent;scheme=https;package=${config.package};` +
    `S.browser_fallback_url=${encodeURIComponent(back.href)};end`
  );
}

/** Whether the wait that started at `since` still runs. A date ahead of the clock (it was set back) does not count. */
export function isWaiting(
  since: number | null,
  now: number,
  waitMs = APP_HANDOVER_DEFAULTS.waitMs,
): boolean {
  return since !== null && now >= since && now - since < waitMs;
}
