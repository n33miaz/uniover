import type { AppKey } from './app-identity';
import { isAndroid, readInstallEnv } from './install-env';

/** The name that every installed app shows. */
export const APP_NAME = 'UniOver';

/**
 * The revision of the installed name and icon, which every manifest carries in its `start_url`. Raise it, in the four
 * manifests too, only for a change that is worth replacing every installation (ADR 0052). An icon without it is of the first.
 */
export const APP_REVISION = 2;
const REVISION_PARAM = 'uniover_rev';

/** In `localStorage`, one per app: an installation of the current revision already opened on this device, or was made on it. */
const CURRENT_PREFIX = 'uniover.app-revision.';
/** One per app: this device proved that the installed one is old. In `localStorage` where the proof lasts, or in `sessionStorage`. */
const OUTDATED_PREFIX = 'uniover.app-revision.outdated.';

/** The revision in a `start_url`; `null` when it cannot be read. */
export function revisionOf(startUrl: string): number | null {
  if (!URL.canParse(startUrl)) return null;
  const revision = new URL(startUrl).searchParams.get(REVISION_PARAM);
  if (revision === null) return 1;
  return /^\d{1,6}$/.test(revision) ? Number(revision) : null;
}

/** Chrome itself, not another browser made from Chromium: only the brands tell them apart. */
export function isGoogleChrome(win: Window): boolean {
  const { userAgentData } = win.navigator as Navigator & {
    userAgentData?: { readonly brands?: readonly { readonly brand: string }[] };
  };
  return !!userAgentData?.brands?.some(({ brand }) => brand === 'Google Chrome');
}

/**
 * Whether the proof may outlive the window. It takes a browser that tells when the app was removed or installed again; if not,
 * a new installation could be locked for good. Only Chrome documents both signs (ADR 0052). On Android it is not needed: the
 * `start_url` only changes together with the name that the person accepted, so an opening with the current one is the proof
 * that the update in place is done, and no event tells of it.
 */
export function proofLasts(win: Window): boolean {
  return (
    !isAndroid(readInstallEnv(win)) &&
    'onbeforeinstallprompt' in win &&
    'onappinstalled' in win &&
    isGoogleChrome(win)
  );
}

/**
 * Whether there is proof that this window belongs to an older installation of `app`. `launch` is the `start_url` that opened
 * the window, or `null` when the address is already another one. An installation never goes back to an older revision, so a
 * device that already has a current one is not taken for old by a link that somebody copied from an old icon. The opposite
 * does happen on a computer: Chrome changes the stored `start_url` and leaves the old name, so a proof that `lasts` is not undone by it.
 */
export function installedIsOutdated(
  win: Window,
  app: AppKey,
  launch: string | null,
  lasts = false,
): boolean {
  try {
    const known = CURRENT_PREFIX + app;
    const proof = OUTDATED_PREFIX + app;
    const store = lasts ? win.localStorage : win.sessionStorage;
    const revision = launch === null ? null : revisionOf(launch);
    if (revision !== null && revision < APP_REVISION) {
      if (win.localStorage.getItem(known) !== String(APP_REVISION)) store.setItem(proof, '1');
    } else if (revision !== null && !(lasts && store.getItem(proof) !== null)) {
      win.localStorage.setItem(known, String(APP_REVISION));
      store.removeItem(proof);
    }
    return (
      store.getItem(proof) !== null && win.localStorage.getItem(known) !== String(APP_REVISION)
    );
  } catch {
    return false;
  }
}

/** Whether this device already had an installation of the current revision of `app`. */
export function currentIsKnown(win: Window, app: AppKey): boolean {
  return win.localStorage.getItem(CURRENT_PREFIX + app) === String(APP_REVISION);
}

/** In `localStorage`, one per app: when the person chose to go on with the old installation for now. */
const LATER_PREFIX = 'uniover.app-revision.later.';

/** When the person put the screen of an old installation of `app` off; `null` when never. */
export function putOffSince(win: Window, app: AppKey): number | null {
  try {
    return Number(win.localStorage.getItem(LATER_PREFIX + app)) || null;
  } catch {
    return null;
  }
}

export function putOff(win: Window, app: AppKey, now: number): void {
  try {
    win.localStorage.setItem(LATER_PREFIX + app, String(now));
  } catch {
    // The window that asked stays free; the next opening asks again.
  }
}

/** The browser told that the old installation of `app` is gone; `replaced` when it also told that another one was made. */
export function oldInstallationIsGone(win: Window, app: AppKey, replaced: boolean): void {
  try {
    if (replaced) win.localStorage.setItem(CURRENT_PREFIX + app, String(APP_REVISION));
    win.localStorage.removeItem(OUTDATED_PREFIX + app);
  } catch {
    // Without storage there is no proof to end.
  }
}
