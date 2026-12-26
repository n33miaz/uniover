import { Page } from '@playwright/test';

/** What the browser of a device tells the page. */
export interface Device {
  readonly userAgent: string;
  readonly platform: string;
  readonly maxTouchPoints: number;
  /** `navigator.userAgentData.platform`, only in Chromium. */
  readonly uaPlatform?: string;
}

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';

export const ANDROID: Device = {
  userAgent: `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`,
  platform: 'Linux armv81',
  maxTouchPoints: 5,
  uaPlatform: 'Android',
};
export const IPHONE: Device = {
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  platform: 'iPhone',
  maxTouchPoints: 5,
};
export const WINDOWS: Device = {
  userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
  platform: 'Win32',
  maxTouchPoints: 0,
  uaPlatform: 'Windows',
};
export const MAC: Device = {
  userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`,
  platform: 'MacIntel',
  maxTouchPoints: 0,
  uaPlatform: 'macOS',
};
/** An Android phone that asked for the site for computers. */
export const DESKTOP_SITE: Device = {
  ...ANDROID,
  userAgent: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`,
  uaPlatform: 'Linux',
};

/** The one-time install request of Chromium, which the test browser never makes by itself. */
export async function offerInstall(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => Promise.resolve(),
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    window.dispatchEvent(event);
  });
}

/** Makes the pages opened from now on see this device, whatever the browser of the project is. */
export async function useDevice(page: Page, device: Device): Promise<void> {
  await page.addInitScript(({ uaPlatform, ...told }) => {
    const all = { ...told, userAgentData: uaPlatform && { platform: uaPlatform } };
    for (const [name, value] of Object.entries(all)) {
      Object.defineProperty(Navigator.prototype, name, { get: () => value, configurable: true });
    }
  }, device);
}
