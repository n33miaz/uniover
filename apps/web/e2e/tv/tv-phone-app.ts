import type { BrowserContext } from '@playwright/test';
import { OWNER_ID } from '../auth/identity-mock';

export const HASH = 'ab'.repeat(32);

/** The plugin of the app: it finds one TV, pairs by code and keeps every key in `window.tvKeys`. */
export async function installApp(
  context: BrowserContext,
  links: Record<string, string | null>,
  method: 'code' | 'allow' = 'code',
) {
  await context.addInitScript(
    ({ account, stored, hash, method }) => {
      const key = `uniover.tv.phone.${account}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(stored));
      const status = {
        reachable: true,
        needsPairing: false,
        needsPermission: false,
        power: 'on',
        app: null,
        volume: 22,
      };
      const native = { id: 'n1', family: method === 'allow' ? 'samsung' : 'android', name: 'Sala' };
      const paired = new Set(Object.keys(JSON.parse(localStorage.getItem(key)!)));
      const keys: string[] = [];
      const UniOverTv = {
        info: async () => ({
          version: 2,
          needsPermission: false,
          families: [
            { id: native.family, features: ['key', 'text', 'launch', 'powerOff', 'wake'] },
          ],
        }),
        list: async () => ({
          tvs: [...paired].map((id) => ({ ...status, reachable: false, ...native, id })),
        }),
        accountHash: async () => ({ hash }),
        discover: async () => {
          if (method === 'allow') {
            await new Promise<void>((resolve) => {
              Object.assign(window, { finishTvSearch: resolve });
            });
            return {
              tvs: [
                { ...native, id: 'f1' },
                { ...native, id: 'f2', name: 'Quarto' },
              ],
            };
          }
          return { tvs: [{ ...native, id: 'f1' }] };
        },
        pairStart: async () => ({ method }),
        pairFinish: async () => {
          paired.add('n1');
          return { tv: native };
        },
        pairCancel: async () => ({}),
        wake: async () => status,
        key: async ({ key: name }: { key: string }) => {
          keys.push(name);
          return {};
        },
        forget: async () => ({}),
        addListener: (name: string, callback: (event: object) => void) => {
          if (name === 'tvPairing') {
            Object.assign(window, {
              expireTvPairing: () => callback({ id: 'f1', phase: 'expired' }),
            });
          }
          return { remove: () => undefined };
        },
      };
      Object.assign(window, {
        tvKeys: keys,
        Capacitor: { Plugins: { UniOverTv } },
      });
    },
    { account: OWNER_ID, stored: links, hash: HASH, method },
  );
}
