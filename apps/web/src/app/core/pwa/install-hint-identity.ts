import { isAndroid, isStandalone } from './install-env';
import { APP_LAUNCH_PARAM, APP_WINDOW_KEY, ALL_SCOPES } from './install-hint-helpers';
import type { InstallScope } from './install-hint-memory';

/** Identidade desta janela, gravada somente quando ela abre pelo start_url do manifest. */
export function readWindowScope(
  win: Window | null,
  env: Parameters<typeof isStandalone>[0],
  loadScope: InstallScope,
): InstallScope | null {
  if (!win || !isStandalone(env)) return null;
  try {
    const launched = new URL(win.location.href).searchParams.get(APP_LAUNCH_PARAM);
    if (launched === loadScope) win.sessionStorage.setItem(APP_WINDOW_KEY, launched);
    const saved = win.sessionStorage.getItem(APP_WINDOW_KEY);
    return ALL_SCOPES.find((scope) => scope === saved) ?? null;
  } catch {
    return null;
  }
}

/** No Chrome Android, consulta o ID instalado deste manifest, sem confundir com o PWA geral. */
export async function queryInstalledRelated(
  win: Window | null,
  env: Parameters<typeof isAndroid>[0],
  loadScope: InstallScope,
  onResult: (installed: boolean) => void,
): Promise<void> {
  if (!isAndroid(env)) return;
  const nav = win?.navigator as Navigator & {
    getInstalledRelatedApps?: () => Promise<readonly { platform: string; id?: string }[]>;
  };
  if (typeof nav?.getInstalledRelatedApps !== 'function') return;
  try {
    const apps = await nav.getInstalledRelatedApps();
    const id = new URL(loadScope === 'root' ? '/' : `/${loadScope}/`, win!.location.origin).href;
    onResult(apps.some((app) => app.platform === 'webapp' && app.id === id));
  } catch {
    // Safari, Firefox e navegadores que recusam a consulta conservam a identidade da janela.
  }
}
