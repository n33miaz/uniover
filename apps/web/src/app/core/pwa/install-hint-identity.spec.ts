import { describe, expect, it, vi } from 'vitest';
import { readInstallEnv } from './install-env';
import { queryInstalledRelated, readWindowScope } from './install-hint-identity';
import { APP_LAUNCH_PARAM, APP_WINDOW_KEY } from './install-hint-helpers';

const env = (userAgent: string, standalone: boolean) =>
  readInstallEnv({
    navigator: { userAgent, maxTouchPoints: 5 },
    matchMedia: () => ({ matches: standalone }),
  } as unknown as Window);

const ANDROID = 'Mozilla/5.0 (Linux; Android 14) Chrome/126 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1';

function fakeWindow(href: string, apps?: () => Promise<unknown>) {
  const store = new Map<string, string>();
  return {
    location: new URL(href),
    navigator: { getInstalledRelatedApps: apps },
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  } as unknown as Window;
}

describe('readWindowScope', () => {
  it('keeps the launch scope of a standalone window', () => {
    const win = fakeWindow(`https://app.test/treino/?${APP_LAUNCH_PARAM}=treino`);
    expect(readWindowScope(win, env(ANDROID, true), 'treino')).toBe('treino');
    expect(win.sessionStorage.getItem(APP_WINDOW_KEY)).toBe('treino');
  });

  it('answers nothing in a browser tab', () => {
    const win = fakeWindow(`https://app.test/treino/?${APP_LAUNCH_PARAM}=treino`);
    expect(readWindowScope(win, env(ANDROID, false), 'treino')).toBeNull();
  });
});

describe('queryInstalledRelated', () => {
  it('reports whether this manifest is installed', async () => {
    const onResult = vi.fn();
    const win = fakeWindow('https://app.test/treino/', async () => [
      { platform: 'webapp', id: 'https://app.test/treino/' },
    ]);
    await queryInstalledRelated(win, env(ANDROID, false), 'treino', onResult);
    await queryInstalledRelated(win, env(ANDROID, false), 'root', onResult);
    expect(onResult.mock.calls).toEqual([[true], [false]]);
  });

  it('stays silent outside Android and when the query is refused', async () => {
    const onResult = vi.fn();
    const win = fakeWindow('https://app.test/', () => Promise.reject(new Error('refused')));
    await queryInstalledRelated(win, env(IPHONE, false), 'root', onResult);
    await queryInstalledRelated(win, env(ANDROID, false), 'root', onResult);
    expect(onResult).not.toHaveBeenCalled();
  });
});
