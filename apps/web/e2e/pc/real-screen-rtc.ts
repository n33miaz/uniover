import { Page } from '@playwright/test';
import { installFakeRtc } from './rtc-fake';

/**
 * The PC control channel stays on the fake (`rtc-fake.ts`) and the screen session gets the browser's real
 * `RTCPeerConnection`. The screen opens by itself as soon as `/pc/tela` loads, so the choice cannot wait for a tap: each
 * connection is created on first use, from the label of its first data channel (`screen` for the screen session,
 * `pointer` for the control channel; both create a channel before anything else).
 */
export async function routeScreenToNativeRtc(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__nativeRtc'] = window.RTCPeerConnection;
  });
  await installFakeRtc(page);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const Fake = w['RTCPeerConnection'] as new (config?: unknown) => object;
    const Native = w['__nativeRtc'] as new (config?: unknown) => object;
    w['RTCPeerConnection'] = function (config?: unknown) {
      let target: object | null = null;
      const pick = (label: string): object =>
        (target ??= label === 'screen' ? new Native(config) : new Fake(config));
      return new Proxy(
        {},
        {
          get(_, key) {
            if (key === 'createDataChannel' && target === null) {
              return (label: string, init?: RTCDataChannelInit) =>
                (pick(label) as RTCPeerConnection).createDataChannel(label, init);
            }
            const real = target ?? pick('');
            const value: unknown = Reflect.get(real, key, real);
            return typeof value === 'function' ? value.bind(real) : value;
          },
          set(_, key, value) {
            const real = target ?? pick('');
            return Reflect.set(real, key, value, real);
          },
        },
      );
    };
  });
}

/** Leaving the module (the header back link) is how the person ends the screen session now that it opens by itself. */
export async function leavePcModule(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await page.locator('app-pc-page').waitFor({ state: 'detached' });
}
