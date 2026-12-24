import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';

// The service worker would hide the requests of the page from the test.
test.use({ serviceWorkers: 'block' });

/** Folder of the images to look at; without the variable the test only measures. */
const SHOTS = process.env['INSTALL_SHOTS'];

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SYSTEMS = [
  {
    name: 'Android',
    ua: `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`,
    says: 'Escolha instalar ou adicionar à tela inicial',
  },
  {
    name: 'iPhone',
    ua: `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`,
    says: 'Escolha Adicionar à Tela de Início',
  },
  {
    name: 'Windows',
    ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
    says: 'O programa deixa você controlar este PC pelo celular.',
  },
  {
    name: 'Mac',
    ua: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`,
    says: 'No Safari: Arquivo > Adicionar ao Dock.',
  },
];

/** A touch screen makes a Mac an iPad, and the devices of these projects have one. */
async function noTouch(page: Page): Promise<void> {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 0 }),
  );
}

async function open(page: Page): Promise<void> {
  await page.goto('/instalar');
  await expect(page.getByRole('heading', { level: 1, name: 'Instale o UniOver' })).toBeVisible();
  await expect(page.locator('#boot-skeleton, app-update-skeleton .bs-root')).toHaveCount(0);
}

test.beforeEach(async ({ context }) => {
  await mockIdentityApi(context);
});

for (const system of SYSTEMS) {
  test.describe(system.name, () => {
    test.use({ userAgent: system.ua });

    test(`opens on the ${system.name} in use, accessible and with room to tap`, async ({
      page,
    }) => {
      await noTouch(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page);
      const hero = page.locator('.hero');
      await expect(hero).toHaveAttribute('data-system', system.name);
      await expect(hero).toContainText(system.says);
      await expect(page.locator('.others h3')).toHaveCount(3);
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
    });

    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ]) {
      for (const colorScheme of ['light', 'dark'] as const) {
        test(`is drawn in ${width}x${height}, ${colorScheme}`, async ({ page }) => {
          test.skip(!SHOTS, 'only to look at the page');
          await noTouch(page);
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          await open(page);
          await screenshot(page, `${SHOTS}/${system.name}-${width}-${colorScheme}.png`, {
            fullPage: true,
          });
        });
      }
    }
  });
}

test('the presentation leads here without an account', async ({ page }) => {
  await page.goto('/conhecer');
  await page.getByRole('link', { name: 'Instalar', exact: true }).first().click();
  await expect(page).toHaveURL(/\/instalar$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Instale o UniOver' })).toBeVisible();
});

test.describe('the install request', () => {
  test.use({ userAgent: SYSTEMS[0].ua });

  test('opens the dialog of the system and says when it is done', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await page.evaluate(() => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => Promise.resolve(),
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      });
      window.dispatchEvent(event);
    });
    await page.getByRole('button', { name: 'Instalar', exact: true }).click();
    await expect(page.locator('.hero').getByRole('status')).toContainText(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    await settle(page);
    await expectNoA11yViolations(page);
  });
});
