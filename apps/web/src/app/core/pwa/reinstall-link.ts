import { APP_HANDOVER_DEFAULTS, handoverIntent } from '../native/app-handover/app-handover.rules';
import { isGoogleChrome } from './app-revision';

/** In the address of the install page: it was opened to replace an old installation of the web app. */
export const REINSTALL_PARAM = 'trocar';
export const REINSTALL_PATH = `/instalar?${REINSTALL_PARAM}`;

/** The Android package of the browser that runs the installed app; `null` when it is not known for certain. */
function browserPackage(win: Window): string | null {
  const { userAgent } = win.navigator;
  if (/\bSamsungBrowser\/\d/.test(userAgent)) return 'com.sec.android.app.sbrowser';
  if (/\bEdgA\/\d/.test(userAgent)) return 'com.microsoft.emmx';
  return isGoogleChrome(win) ? 'com.android.chrome' : null;
}

/**
 * Where an old web app on Android goes to be replaced. An ordinary link to the install page stays inside the installed app, so
 * the address names the browser; where it is not known, it is the ordinary one, for a new tab.
 */
export function reinstallLink(win: Window): string {
  const browser = browserPackage(win);
  const { origin } = win.location;
  const intent =
    browser &&
    handoverIntent(origin + REINSTALL_PATH, origin, {
      ...APP_HANDOVER_DEFAULTS,
      package: browser,
      mark: 'navegador',
      paths: ['/instalar'],
    });
  return intent || REINSTALL_PATH;
}
