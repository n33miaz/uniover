import type { BrowserContext } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { afterFrames, expectNoA11yViolations } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from './tv-mock';
import { installApp } from './tv-phone-app';

// The API is played by routes of Playwright, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['TV_ACCEPT_SHOTS'];

const REASONS = [
  ['refused_at_once', 'A TV recusou sem perguntar', /libere UniOver Phone/],
  ['refused', 'A TV recusou este celular', /escolha Permitir na TV/],
  ['unreachable', 'A TV não respondeu', /Veja se “Sala” está ligada e no mesmo Wi-Fi/],
  ['tv_off', 'A TV está desligada', /Ligue “Sala” e tente de novo/],
] as const;

/** The TV ends the question with `code`; one that is off never gets to ask. */
const ends = (context: BrowserContext, code: string) =>
  context.addInitScript((error) => {
    const { UniOverTv } = (
      window as unknown as { Capacitor: { Plugins: { UniOverTv: Record<string, unknown> } } }
    ).Capacitor.Plugins;
    let tell: (event: object) => void = () => undefined;
    Object.assign(UniOverTv, {
      discover: async () => ({ tvs: [{ id: 'f1', family: 'samsung', name: 'Sala' }] }),
      addListener: (name: string, listener: (event: object) => void) => {
        if (name === 'tvPairing') tell = listener;
        return { remove: () => undefined };
      },
      pairStart: async () => {
        if (error === 'tv_off') throw Object.assign(new Error(error), { code: error });
        setTimeout(() => tell({ id: 'f1', phase: 'failed', error }));
        return { method: 'allow' };
      },
    });
  }, code);

test.beforeEach(async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app is an Android WebView');
  const identity = await mockIdentityApi(context);
  const tv = await mockTvApi(context, identity);
  tv.tvs = [];
  await installFakeEventSource(page);
  identity.loggedIn = true;
});

for (const [code, title, how] of REASONS) {
  test(`says what to do when the TV ends with ${code}`, async ({ context, page }) => {
    await installApp(context, {}, 'allow');
    await ends(context, code);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/tv/configurar');
    await page.getByRole('button', { name: 'Conectar nova TV', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar nova TV' });
    await sheet.getByRole('button', { name: 'Sala', exact: true }).click();
    await expect(sheet.getByRole('heading', { name: title })).toBeVisible();
    await expect(sheet.getByRole('alert')).toHaveText(how);

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const [width, height] of [
        [360, 740],
        [768, 1024],
        [1280, 800],
      ]) {
        await page.setViewportSize({ width, height });
        await afterFrames(page);
        await expectNoHorizontalScroll(page);
        await expect(sheet.getByRole('button', { name: 'Tentar de novo' })).toBeInViewport({
          ratio: 1,
        });
        await expectNoA11yViolations(page);
        if (SHOTS) await screenshot(page, `${SHOTS}/${code}-${width}-${colorScheme}.png`);
      }
    }
  });
}
