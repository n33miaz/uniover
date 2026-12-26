import { _android, chromium, devices } from 'playwright';
import { readSettledPage, readStableEnvironment } from './page-record.mjs';

const CLOSE_TIMEOUT_MS = 10_000;

/** Closing must never hold a finished comparison: the process ends right after it anyway. */
const closeWithin = (closing) =>
  Promise.race([
    closing.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS)),
  ]);

export const SHELL_TOKEN = / UniOverApp\/\d+\.\d+\.\d+$/;

/** The installed app, started from a clean state. `page` is the page that the app itself opened. */
export async function openApp({ packageName, siteOrigin, setup, settleMs, timeoutMs, loadsMs }) {
  const [device] = await _android.devices();
  if (!device) throw new Error('no Android device is connected');
  device.setDefaultTimeout(timeoutMs);
  const shell = async (command) => (await device.shell(command)).toString().trim();

  await shell(`pm clear ${packageName}`);
  await shell(`wm size ${setup.size}`);
  await shell(`cmd uimode night ${setup.scheme === 'dark' ? 'yes' : 'no'}`);
  await shell('input keyevent KEYCODE_WAKEUP');
  await shell('wm dismiss-keyguard');
  console.log(await shell(`am start -W -n ${packageName}/.MainActivity`));
  const webView = await device.webView({ pkg: packageName }, { timeout: timeoutMs });
  const page = await webView.page();
  page.setDefaultTimeout(timeoutMs);
  // Playwright gives every page it opens a light color scheme and full motion: here the phone decides.
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
  // The offline page or any other address here means that the app did not open the site.
  await page.waitForURL((url) => url.origin === siteOrigin, { waitUntil: 'load' });
  // The first launch is slow enough for the site to give up waiting for the session: let it finish, record later.
  await readSettledPage(page, { settleMs, timeoutMs, loadsMs });
  const environment = await readStableEnvironment(page, timeoutMs);
  if (!SHELL_TOKEN.test(environment.userAgent)) {
    throw new Error(`the app does not declare its version: ${environment.userAgent}`);
  }
  if (environment.colorScheme !== setup.scheme) {
    throw new Error(
      `the app is ${environment.colorScheme}, and the setup asks for ${setup.scheme}`,
    );
  }
  return {
    page,
    environment,
    webViewVersion: /Chrome\/([\d.]+)/.exec(environment.userAgent)?.[1],
    androidVersion: await shell('getprop ro.build.fingerprint'),
    screenshotDevice: () => device.screenshot(),
    close: () => closeWithin(device.close()),
  };
}

/** A mobile Chromium with the same viewport, insets, language and preferences as the app. */
export async function openBrowser(
  environment,
  { profile, siteOrigin, settleMs, timeoutMs, loadsMs },
) {
  // Android draws text without hinting; with it, desktop Linux gives lines another size.
  const browser = await chromium.launch({ args: ['--font-render-hinting=none'] });
  const { userAgent, insets, ...screenOptions } = environment;
  const context = await browser.newContext({
    ...devices[profile],
    ...screenOptions,
    userAgent: devices[profile].userAgent + SHELL_TOKEN.exec(userAgent)[0],
  });
  context.setDefaultTimeout(timeoutMs);
  const page = await context.newPage();
  // The app draws behind the system bars and the site pads by these insets: without them every box would be shifted.
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets });
  // The app has already opened the site once: same starting point.
  await page.goto(siteOrigin);
  await readSettledPage(page, { settleMs, timeoutMs, loadsMs });
  return { browser, page, close: () => closeWithin(browser.close()) };
}

/** Share (0 to 1) of pixels that clearly differ between two PNG files, or 1 when the sizes differ. */
export async function screenshotDifference(browser, web, app) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(
      async (sources) => {
        const [first, second] = await Promise.all(
          sources.map(async (source) => {
            const image = new Image();
            image.src = `data:image/png;base64,${source}`;
            await image.decode();
            const canvas = new OffscreenCanvas(image.width, image.height);
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, image.width, image.height);
          }),
        );
        if (first.width !== second.width || first.height !== second.height) return 1;
        let different = 0;
        for (let i = 0; i < first.data.length; i += 4) {
          const distance = [0, 1, 2].reduce(
            (sum, channel) => sum + Math.abs(first.data[i + channel] - second.data[i + channel]),
            0,
          );
          if (distance > 96) different++;
        }
        return different / (first.data.length / 4);
      },
      [web.toString('base64'), app.toString('base64')],
    );
  } finally {
    await page.close();
  }
}
